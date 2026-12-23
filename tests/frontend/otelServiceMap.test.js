// SPDX-License-Identifier: Apache-2.0
// otelServiceMap.test.js - the graph of the Service Map page.

import { describe, expect, it } from "vitest";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  OTHER_SERVICES,
  edgeWidth,
  groupTopServices,
  layoutServiceGraph,
  neighbours,
  smoothPath,
  showsPlainBoxes,
} from "../../src/frontend/components/otel/serviceMapGraph.js";

const node = (service, spans, errors = 0, p95 = 1) => ({ service, spans, errors, p95 });
const edge = (source, target, calls, errors = 0, p95 = 1) => ({ source, target, calls, errors, p95 });

describe("groupTopServices", () => {
  it("keeps a small map as it is", () => {
    const nodes = [node("a", 1), node("b", 2)];
    const edges = [edge("a", "b", 1)];
    expect(groupTopServices(nodes, edges, 5)).toEqual({ nodes, edges, otherCount: 0 });
  });

  it("joins the quiet services into one node", () => {
    const nodes = [node("a", 100, 1, 5), node("b", 50), node("c", 10, 2, 9), node("d", 5, 1, 3)];
    const edges = [edge("a", "b", 40), edge("a", "c", 10, 1, 7), edge("a", "d", 5, 1, 2), edge("c", "d", 3), edge("d", "a", 1)];
    const result = groupTopServices(nodes, edges, 2);

    expect(result.otherCount).toBe(2);
    expect(result.nodes.map((item) => item.service)).toEqual(["a", "b", OTHER_SERVICES]);
    expect(result.nodes[2]).toEqual({ service: OTHER_SERVICES, spans: 15, errors: 3, p95: 9, grouped: 2 });
    // a->c and a->d join; c->d is inside the group and goes; d->a stays.
    expect(result.edges).toEqual([
      edge("a", "b", 40),
      { source: "a", target: OTHER_SERVICES, calls: 15, errors: 2, p95: 7, grouped: true },
      edge(OTHER_SERVICES, "a", 1),
    ]);
  });
});

describe("layoutServiceGraph", () => {
  it("puts a caller left of the service it calls", () => {
    const { positions, edgePoints } = layoutServiceGraph([node("a", 1), node("b", 1)], [edge("a", "b", 1)]);
    expect(positions.a.x + NODE_WIDTH).toBeLessThan(positions.b.x);
    expect(edgePoints["a->b"].length).toBeGreaterThanOrEqual(2);
  });

  it("gives the top left corner of each node", () => {
    const { positions } = layoutServiceGraph([node("a", 1)], []);
    expect(positions.a).toEqual({ x: 20, y: 20 });
    expect(NODE_HEIGHT).toBeGreaterThan(0);
  });
});

describe("drawing helpers", () => {
  it("draws a smooth path through the points", () => {
    expect(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe("M 0 0 L 10 0");
    expect(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }])).toBe("M 0 0 Q 10 0 10 5 L 10 10");
    expect(smoothPath([])).toBe("");
  });

  it("gives busier edges a wider line", () => {
    expect(edgeWidth(0, 100)).toBe(1);
    expect(edgeWidth(100, 100)).toBe(3.5);
    expect(edgeWidth(10, 100)).toBeGreaterThan(1);
  });

  it("lists the callers and the called services, busiest first", () => {
    const edges = [edge("a", "b", 1), edge("c", "b", 5), edge("b", "d", 2)];
    const result = neighbours(edges, "b");
    expect(result.callers.map((item) => item.source)).toEqual(["c", "a"]);
    expect(result.called.map((item) => item.target)).toEqual(["d"]);
  });
});

describe("showsPlainBoxes", () => {
  it("keeps the names of a small map at every zoom", () => {
    expect(showsPlainBoxes(18, 0.1)).toBe(false);
    expect(showsPlainBoxes(99, 0.05)).toBe(false);
  });

  it("shows plain boxes on a large map that is zoomed far out", () => {
    expect(showsPlainBoxes(100, 0.3)).toBe(true);
    expect(showsPlainBoxes(500, 0.44)).toBe(true);
  });

  it("shows names on a large map at a normal zoom", () => {
    expect(showsPlainBoxes(500, 0.45)).toBe(false);
    expect(showsPlainBoxes(500, 1)).toBe(false);
  });
});
