// SPDX-License-Identifier: Apache-2.0
// otelStorageCharts.test.js - numbers and chart options of the OTel Storage view.

import { describe, it, expect } from "vitest";
import {
  axisBytes,
  bytesStep,
  columnsChartHeight,
  columnsOption,
  columnsWithSize,
  compressionRatio,
  partitionsOption,
  partsHealth,
  ttlText,
  writesOption,
} from "../../src/frontend/components/otel/storageCharts.js";

const KB = 1024;
const MB = 1024 * KB;

describe("compressionRatio", () => {
  it("divides uncompressed by compressed bytes", () => {
    expect(compressionRatio({ compressedBytes: "100", uncompressedBytes: "800" })).toBe(8);
  });

  it("gives null when nothing is compressed", () => {
    expect(compressionRatio({ compressedBytes: 0, uncompressedBytes: 10 })).toBeNull();
    expect(compressionRatio(undefined)).toBeNull();
  });
});

describe("partsHealth", () => {
  const limits = { delayInsert: 1000 };

  it("is ok below half of parts_to_delay_insert", () => {
    expect(partsHealth(10, limits)).toBe("ok");
  });

  it("warns from half of parts_to_delay_insert", () => {
    expect(partsHealth(500, limits)).toBe("warning");
  });

  it("is danger from parts_to_delay_insert", () => {
    expect(partsHealth(1000, limits)).toBe("danger");
  });

  it("is unknown without the limit", () => {
    expect(partsHealth(10, null)).toBe("unknown");
  });
});

describe("ttlText", () => {
  it("shows days", () => {
    expect(ttlText(null)).toBe("No TTL");
    expect(ttlText({ days: 1 })).toBe("1 day");
    expect(ttlText({ days: 72 / 24 })).toBe("3 days");
    expect(ttlText({ days: 0.5 })).toBe("0.5 days");
  });

  it("shows a custom rule when the days are not known", () => {
    expect(ttlText({ text: "x", days: null })).toBe("Custom rule");
  });
});

describe("bytesStep and axisBytes", () => {
  it("gives whole binary units", () => {
    expect(bytesStep(21 * KB)).toBe(5 * KB);
    expect(bytesStep(400 * KB)).toBe(100 * KB);
    expect(bytesStep(3 * MB)).toBe(1 * MB);
    expect(bytesStep(900)).toBe(200);
  });

  it("gives 1 for no data", () => {
    expect(bytesStep(0)).toBe(1);
  });

  it("drops a .0 from the label", () => {
    expect(axisBytes(5 * KB)).toBe("5 KB");
    expect(axisBytes(2.5 * KB)).toBe("2.5 KB");
    expect(axisBytes(0)).toBe("0 B");
  });
});

describe("partitionsOption", () => {
  const partitions = [
    { partition: "2026-12-01", bytesOnDisk: "2048", rows: "10", parts: "2" },
    { partition: "2026-11-30", bytesOnDisk: "1024", rows: "5", parts: "1" },
  ];

  it("shows the oldest partition first", () => {
    const option = partitionsOption(partitions, "#000");
    expect(option.xAxis.data).toEqual(["2026-11-30", "2026-12-01"]);
    expect(option.series[0].data).toEqual([1024, 2048]);
  });

  it("turns the labels when there are many bars", () => {
    const many = Array.from({ length: 100 }, (_, index) => ({ partition: String(index), bytesOnDisk: 1, rows: 1, parts: 1 }));
    expect(partitionsOption(many, "#000").xAxis.axisLabel.rotate).toBe(45);
    expect(partitionsOption(partitions, "#000").xAxis.axisLabel.rotate).toBe(0);
  });

  it("puts the axis top on a whole step", () => {
    const option = partitionsOption(partitions, "#000");
    expect(option.yAxis.max % option.yAxis.interval).toBe(0);
    expect(option.yAxis.max).toBeGreaterThanOrEqual(2048);
  });
});

describe("columnsOption", () => {
  const columns = [
    { name: "SpanId", type: "String", compressedBytes: "400", uncompressedBytes: "800" },
    { name: "Duration", type: "UInt64", compressedBytes: "100", uncompressedBytes: "800" },
    { name: "Empty", type: "String", compressedBytes: "0", uncompressedBytes: "0" },
  ];

  it("leaves out columns without a size and puts the largest at the top", () => {
    const option = columnsOption(columns, "#000");
    expect(option.yAxis.data).toEqual(["Duration", "SpanId"]);
    expect(columnsWithSize(columns)).toBe(2);
  });

  it("gives a minimum height", () => {
    expect(columnsChartHeight([])).toBe(120);
    expect(columnsChartHeight(Array(10).fill(columns[0]))).toBe(240);
  });
});

describe("writesOption", () => {
  it("shows the hour of each row", () => {
    const option = writesOption([{ hour: "2026-12-01 10:00:00", rows: "50" }], "#000");
    expect(option.xAxis.data).toEqual(["10:00"]);
    expect(option.series[0].data).toEqual([50]);
  });
});
