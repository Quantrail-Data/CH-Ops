// SPDX-License-Identifier: Apache-2.0
// WaterfallChart.jsx - the spans of one trace as bars on a time line, one row
// for each span, under its parent. A click on a bar selects the span.

import { useEffect, useMemo, useRef } from "react";
import { chartPalette, disposeChart, initChart, themeColor } from "../../utils/echarts.js";
import { WATERFALL_VISIBLE_ROWS, waterfallHeight, waterfallOption } from "./traceHelpers.js";

// "scrollKey" changes when the page wants the selected span in view, for
// example after "Next error".
export default function WaterfallChart({ rows, selectedSpanId, onSelect, themeKey, scrollKey, colors, criticalIds }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const rowsRef = useRef(rows);
  const onSelectRef = useRef(onSelect);
  rowsRef.current = rows;
  onSelectRef.current = onSelect;

  const option = useMemo(
    () =>
      waterfallOption(rows, {
        palette: chartPalette(),
        errorColor: themeColor("--color-danger", "#e5484d"),
        selectedSpanId,
        textColor: themeColor("--text-primary", "#222"),
        mutedColor: themeColor("--text-muted", "#888"),
        serviceColorMap: colors,
        criticalIds,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- New colors when the theme changes.
    [rows, selectedSpanId, themeKey, colors, criticalIds],
  );

  useEffect(() => {
    const element = containerRef.current;
    const chart = initChart(element);
    chartRef.current = chart;
    chart.on("click", (point) => {
      const row = rowsRef.current[point.dataIndex];
      if (row) onSelectRef.current(row.span);
    });
    const resize = () => chart.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      disposeChart(element);
      chartRef.current = null;
    };
  }, [themeKey]);

  // A new trace starts at the top. A new selection keeps the scroll position.
  const shownRows = useRef(null);
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const next = { ...option };
    if (shownRows.current === rows && next.dataZoom.length) {
      const current = chart.getOption()?.dataZoom?.[0];
      if (current) {
        next.dataZoom = next.dataZoom.map((zoom) => {
          const kept = { ...zoom, start: current.start, end: current.end };
          delete kept.startValue;
          delete kept.endValue;
          return kept;
        });
      }
    }
    chart.setOption(next, true);
    shownRows.current = rows;
    chart.resize();
  }, [option, rows]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !scrollKey || rows.length <= WATERFALL_VISIBLE_ROWS) return;
    const index = rows.findIndex((row) => row.span.spanId === selectedSpanId);
    if (index < 0) return;
    const startValue = Math.max(0, Math.min(index - 5, rows.length - WATERFALL_VISIBLE_ROWS));
    chart.dispatchAction({ type: "dataZoom", dataZoomIndex: 0, startValue, endValue: startValue + WATERFALL_VISIBLE_ROWS - 1 });
  }, [scrollKey]); // eslint-disable-line react-hooks/exhaustive-deps -- Only when the page asks.

  return <div ref={containerRef} style={{ width: "100%", height: waterfallHeight(rows.length) }} />;
}
