// SPDX-License-Identifier: Apache-2.0
// storageCharts.js - ECharts options and numbers of the OTel Storage view.
// Pure functions, so they are easy to test.

import { formatBytes, formatRows } from "../../utils/exportApi.js";

// Above this many bars, the labels turn and only some are shown.
const MANY_BARS = 30;

export function compressionRatio(totals) {
  const compressed = Number(totals?.compressedBytes) || 0;
  const uncompressed = Number(totals?.uncompressedBytes) || 0;
  return compressed > 0 ? uncompressed / compressed : null;
}

// "warning" at half of parts_to_delay_insert, "danger" from it. ClickHouse
// slows inserts down from parts_to_delay_insert.
export function partsHealth(maxPartsInPartition, partsLimits) {
  const delay = partsLimits?.delayInsert;
  if (!delay) return "unknown";
  if (maxPartsInPartition >= delay) return "danger";
  if (maxPartsInPartition >= delay / 2) return "warning";
  return "ok";
}

export function ttlText(ttl) {
  if (!ttl) return "No TTL";
  if (ttl.days === null || ttl.days === undefined) return "Custom rule";
  return ttl.days === 1 ? "1 day" : `${Number(ttl.days.toFixed(1))} days`;
}

const NICE_STEPS = [1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500];

// A step for a bytes axis in whole binary units (KB, MB, GB), so the labels
// read 5 KB, 10 KB, 15 KB and not 4.9 KB, 9.8 KB.
export function bytesStep(maxValue, ticks = 5) {
  const max = Number(maxValue) || 0;
  if (max <= 0) return 1;
  let unit = 1;
  while (max / unit >= 1024) unit *= 1024;
  const wanted = max / unit / ticks;
  return (NICE_STEPS.find((step) => step >= wanted) ?? 1024) * unit;
}

function bytesAxis(values) {
  const max = Math.max(0, ...values);
  const step = bytesStep(max);
  return {
    type: "value",
    interval: step,
    max: Math.max(step, Math.ceil(max / step) * step),
    axisLabel: { formatter: axisBytes },
    splitLine: { lineStyle: { opacity: 0.4 } },
  };
}

// "5 KB" and not "5.0 KB", so all labels of the axis look the same.
export function axisBytes(value) {
  return formatBytes(value).replace(".0 ", " ");
}

// Size on disk of each partition, oldest first. The server sends them
// newest first and at most 400.
export function partitionsOption(partitions, color) {
  const ordered = [...(partitions || [])].reverse();
  const many = ordered.length > MANY_BARS;
  return {
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      confine: true,
      axisPointer: { type: "shadow" },
      formatter: (points) => {
        const row = ordered[points[0].dataIndex];
        return `${row.partition}<br/>${formatBytes(row.bytesOnDisk)} on disk<br/>${formatRows(row.rows)} rows, ${row.parts} parts`;
      },
    },
    xAxis: {
      type: "category",
      data: ordered.map((row) => row.partition),
      axisLabel: { rotate: many ? 45 : 0, hideOverlap: true },
    },
    yAxis: bytesAxis(ordered.map((row) => Number(row.bytesOnDisk))),
    series: [{ type: "bar", data: ordered.map((row) => Number(row.bytesOnDisk)), itemStyle: { color }, barMaxWidth: 28 }],
  };
}

// The largest columns by size on disk, largest at the top.
export function columnsOption(columns, color) {
  const shown = [...(columns || [])].filter((column) => Number(column.compressedBytes) > 0).reverse();
  return {
    grid: { left: 8, right: 72, top: 8, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      confine: true,
      axisPointer: { type: "shadow" },
      formatter: (points) => {
        const column = shown[points[0].dataIndex];
        const ratio = Number(column.compressedBytes) > 0 ? (Number(column.uncompressedBytes) / Number(column.compressedBytes)).toFixed(1) : "-";
        return `${column.name} (${column.type})<br/>${formatBytes(column.compressedBytes)} on disk, compression ${ratio}x`;
      },
    },
    xAxis: { type: "value", axisLabel: { show: false }, splitLine: { show: false } },
    yAxis: {
      type: "category",
      data: shown.map((column) => column.name),
      axisLabel: { width: 220, overflow: "truncate" },
    },
    series: [{
      type: "bar",
      data: shown.map((column) => Number(column.compressedBytes)),
      itemStyle: { color },
      barMaxWidth: 18,
      label: { show: true, position: "right", formatter: (point) => formatBytes(point.value) },
    }],
  };
}

export function columnsWithSize(columns) {
  return (columns || []).filter((column) => Number(column.compressedBytes) > 0).length;
}

export function columnsChartHeight(columns) {
  return Math.max(120, columnsWithSize(columns) * 24);
}

// Rows written in each hour of the last 24 hours, from system.part_log.
export function writesOption(writesPerHour, color) {
  const rows = writesPerHour || [];
  return {
    grid: { left: 8, right: 16, top: 16, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis",
      confine: true,
      formatter: (points) => `${rows[points[0].dataIndex].hour}<br/>${formatRows(points[0].value)} rows`,
    },
    xAxis: { type: "category", data: rows.map((row) => String(row.hour).slice(11, 16)), axisLabel: { hideOverlap: true } },
    yAxis: { type: "value", axisLabel: { formatter: (value) => formatRows(value) }, splitLine: { lineStyle: { opacity: 0.4 } } },
    series: [{ type: "bar", data: rows.map((row) => Number(row.rows)), itemStyle: { color }, barMaxWidth: 24 }],
  };
}
