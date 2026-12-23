// SPDX-License-Identifier: Apache-2.0
// LogHistogram.jsx - log lines over time, stacked by severity. A drag on the
// chart selects a time range.

import { useEffect, useMemo, useRef } from "react";
import * as echarts from "echarts/core";
import { BrushComponent } from "echarts/components";
import { disposeChart, initChart, themeColor } from "../../utils/echarts.js";
import { histogramOption, severityColors } from "./logHelpers.js";

// A drag on the time axis sets the time range. The shared chart setup has no
// brush, so this chart adds it here.
echarts.use([BrushComponent]);

const HEIGHT = 170;

export default function LogHistogram({ bars, stepSeconds, onSelectRange, themeKey }) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const onSelectRef = useRef(onSelectRange);
  onSelectRef.current = onSelectRange;

  const option = useMemo(
    () => histogramOption(bars, stepSeconds, severityColors(themeColor)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- New colors when the theme changes.
    [bars, stepSeconds, themeKey],
  );

  useEffect(() => {
    const element = containerRef.current;
    const chart = initChart(element);
    chartRef.current = chart;
    chart.on("brushEnd", (event) => {
      const range = event.areas?.[0]?.coordRange;
      // Clear the drawn area: the new range redraws the chart.
      chart.dispatchAction({ type: "brush", areas: [] });
      if (range && range[1] - range[0] >= 1000) onSelectRef.current({ from: new Date(range[0]).toISOString(), to: new Date(range[1]).toISOString() });
    });
    const resize = () => chart.resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      disposeChart(element);
      chartRef.current = null;
    };
  }, [themeKey]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption(option, true);
    // Turns on the drag selection without a toolbox button.
    chart.dispatchAction({ type: "takeGlobalCursor", key: "brush", brushOption: { brushType: "lineX", brushMode: "single" } });
  }, [option]);

  return <div ref={containerRef} className="otel-log-histogram" style={{ width: "100%", height: HEIGHT }} title="Drag on the chart to choose a time range" />;
}
