import akiRaw from './aki_dataset.json';
import houseRaw from './house_dataset.json';
import type { DatasetPayload } from '../engine/types';

export const DEMO_DATASETS: DatasetPayload[] = [
  akiRaw as DatasetPayload,
  houseRaw as DatasetPayload,
];

export function getDemoDatasetById(id: string): DatasetPayload {
  return DEMO_DATASETS.find((d) => d.id === id) ?? DEMO_DATASETS[0];
}
