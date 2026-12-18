import * as echarts from 'echarts';
import { useEffect, useRef } from 'react';

interface EChartBoxProps {
  option: echarts.EChartsOption;
  height?: number;
  onNameClick?: (name: string) => void;
}

export function EChartBox({ option, height = 250, onNameClick }: EChartBoxProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const clickCbRef = useRef(onNameClick);
  clickCbRef.current = onNameClick;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const chart = echarts.init(el, undefined, { renderer: 'canvas' });
    chartRef.current = chart;

    chart.on('click', (params) => {
      if (clickCbRef.current && typeof params?.name === 'string' && params.name) {
        clickCbRef.current(params.name);
      }
    });

    const ro = new ResizeObserver(() => {
      chart.resize();
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge: true, lazyUpdate: false });
  }, [option]);

  return (
    <div
      ref={hostRef}
      className="echart-host"
      style={{ width: '100%', height: `${height}px` }}
    />
  );
}
