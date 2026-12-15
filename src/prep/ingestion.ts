import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import type { ContractStageReport, ContractViolation, Tier1Config } from './types';

export function normalizeColumnNames(columns: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  for (const raw of columns) {
    const rawStr = String(raw ?? '');
    let cleaned = rawStr.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ');
    cleaned = cleaned
      .trim()
      .toLowerCase()
      .replace(/[^0-9a-zA-Z\u4e00-\u9fff]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '');
    if (!cleaned) cleaned = 'col';
    let candidate = cleaned;
    let idx = 2;
    while (used.has(candidate)) {
      candidate = `${cleaned}_${idx}`;
      idx += 1;
    }
    used.add(candidate);
    mapping[rawStr] = candidate;
  }
  return mapping;
}

export function parseRawCsv(
  rawText: string,
  delimiter: string,
  headerRow: number
): { headers: string[]; rows: string[][] } {
  const parsed = Papa.parse<string[]>(rawText, {
    delimiter,
    header: false,
    skipEmptyLines: false,
  });
  const allRows = (parsed.data ?? []).filter(
    (r) => Array.isArray(r) && !(r.length === 1 && String(r[0] ?? '').trim() === '')
  );
  if (allRows.length <= headerRow) {
    return { headers: [], rows: [] };
  }
  const headers = allRows[headerRow].map((h) => String(h ?? '').trim());
  const rows = allRows.slice(headerRow + 1);
  return { headers, rows };
}

export function verifyRawIngestionContract(
  headers: string[],
  rows: string[][],
  targetCol: string
): ContractStageReport {
  const violations: ContractViolation[] = [];
  if (headers.length === 0 || rows.length < 5) {
    violations.push({
      stage: 'raw_ingestion',
      column: null,
      check: 'non_empty_table',
      message: `解析后仅得 ${rows.length} 行 / ${headers.length} 列，无法构成有效表格。`,
      failingSamples: headers.slice(0, 4),
    });
    return { stage: 'raw_ingestion', passed: false, violations, checkedRowsTrain: rows.length, checkedRowsTest: 0 };
  }

  if (headers.length <= 1) {
    violations.push({
      stage: 'raw_ingestion',
      column: headers[0] ?? null,
      check: 'delimiter_column_split',
      message: `整表被解析为单列（分隔符 '${headers[0]?.includes(';') ? ';' : '?'}' 不匹配默认 ','）。`,
      failingSamples: rows.slice(0, 2).map((r) => String(r[0] ?? '')),
    });
  }

  const unnamedCnt = headers.filter((h) => !h || h.startsWith('Unnamed:') || h.startsWith('#')).length;
  const unnamedRatio = unnamedCnt / Math.max(1, headers.length);
  if (unnamedRatio >= 0.35) {
    violations.push({
      stage: 'raw_ingestion',
      column: null,
      check: 'unnamed_header_explosion',
      message: `${Math.round(unnamedRatio * 100)}% 表头为空白或 '#' 元数据说明行，存在前置非数据行。`,
      failingSamples: headers.slice(0, 5),
    });
  }

  const normMap = normalizeColumnNames(headers);
  const normTarget = normalizeColumnNames([targetCol])[targetCol];
  const hasTarget = headers.includes(targetCol) || Object.values(normMap).includes(normTarget);
  if (!hasTarget) {
    violations.push({
      stage: 'raw_ingestion',
      column: targetCol,
      check: 'target_column_present',
      message: `在当前表头中未找到目标列 '${targetCol}'（当前列：${headers.slice(0, 6).join(', ')}...）。`,
      failingSamples: headers.slice(0, 8),
    });
  }

  return {
    stage: 'raw_ingestion',
    passed: violations.length === 0,
    violations,
    checkedRowsTrain: rows.length,
    checkedRowsTest: 0,
  };
}

export function diagnoseAndRepairIngestion(
  rawText: string,
  targetCol: string,
  prevCfg: Tier1Config
): { nextConfig: Tier1Config; patches: string[] } {
  const nextCfg: Tier1Config = {
    ...prevCfg,
    extraNullTokens: [...prevCfg.extraNullTokens],
    decimalCommaCols: [...prevCfg.decimalCommaCols],
    numericCols: [...prevCfg.numericCols],
    datetimeCols: [...prevCfg.datetimeCols],
    categoricalCols: [...prevCfg.categoricalCols],
  };
  const patches: string[] = [];
  const normTarget = normalizeColumnNames([targetCol])[targetCol];
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 15);

  let bestScore = -1e9;
  let bestDelim = prevCfg.delimiter;
  let bestHeader = prevCfg.headerRow;

  for (const delim of [',', ';', '\t', '|']) {
    for (let hIdx = 0; hIdx < Math.min(8, lines.length); hIdx++) {
      const sampleText = lines.slice(hIdx, hIdx + 5).join('\n');
      const res = Papa.parse<string[]>(sampleText, { delimiter: delim, header: false });
      const parsed = res.data ?? [];
      if (parsed.length === 0) continue;
      const hdr = parsed[0].map((c) => String(c ?? '').trim());
      if (hdr.length <= 1) continue;
      const normHdr = new Set(Object.values(normalizeColumnNames(hdr)));
      const hasTarget = hdr.includes(targetCol) || normHdr.has(normTarget);
      const unnamedCnt = hdr.filter((c) => !c || c.startsWith('#') || c.startsWith('Unnamed:')).length;
      const consistentCols = parsed.slice(1).filter((r) => Math.abs(r.length - hdr.length) <= 1).length;
      const score = (hasTarget ? 100 : 0) + hdr.length * 3 - unnamedCnt * 15 + consistentCols * 5 - hIdx * 2;
      if (score > bestScore) {
        bestScore = score;
        bestDelim = delim;
        bestHeader = hIdx;
      }
    }
  }

  if (bestDelim !== prevCfg.delimiter) {
    nextCfg.delimiter = bestDelim;
    patches.push(`探测并切换分隔符为 '${bestDelim}'`);
  }
  if (bestHeader !== prevCfg.headerRow) {
    nextCfg.headerRow = bestHeader;
    patches.push(`跳过前置元数据行，重定位真实表头 header_row=${bestHeader}`);
  }

  return { nextConfig: nextCfg, patches };
}

export async function parseUploadedFileToRawCsv(file: File): Promise<{
  rawCsv: string;
  encodingNote: string;
  columns: string[];
}> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rawCsv = XLSX.utils.sheet_to_csv(sheet);
    const { headers } = parseRawCsv(rawCsv, ',', 0);
    return { rawCsv, encodingNote: 'xlsx', columns: headers };
  }

  const buf = await file.arrayBuffer();
  let rawCsv = '';
  let encodingNote = 'utf-8';
  try {
    rawCsv = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    if (rawCsv.charCodeAt(0) === 0xfeff) {
      rawCsv = rawCsv.slice(1);
      encodingNote = 'utf-8-sig';
    }
  } catch {
    rawCsv = new TextDecoder('gb18030').decode(buf);
    encodingNote = 'gb18030';
  }
  const { headers } = parseRawCsv(rawCsv, ',', 0);
  return { rawCsv, encodingNote, columns: headers };
}
