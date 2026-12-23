// SPDX-License-Identifier: Apache-2.0
// serviceMapGraph.js - the service map as a graph: the busiest services, one
// "Other services" node for the rest, and the positions from dagre.
// No React here, so the rules are easy to test, and the Web Worker can use it.

import dagre from "@dagrejs/dagre";

export const OTHER_SERVICES = "Other services";
export const DEFAULT_SERVICE_LIMIT = 50;
export const NODE_WIDTH = 210;
export const NODE_HEIGHT = 62;

// Keeps the "limit" services with the most spans. The others become one node,
// and their edges join. A p95 of joined edges is the highest p95 of them,
// because percentiles cannot be added.
export function groupTopServices(nodes, edges, limit = DEFAULT_SERVICE_LIMIT) {
  if (nodes.length <= limit) return { nodes, edges, otherCount: 0 };
  const sorted = [...nodes].sort((a, b) => b.spans - a.spans);
  const kept = new Set(sorted.slice(0, limit).map((node) => node.service));
  const rest = sorted.slice(limit);
  const other = {
    service: OTHER_SERVICES,
    spans: rest.reduce((sum, node) => sum + node.spans, 0),
    errors: rest.reduce((sum, node) => sum + node.errors, 0),
    p95: Math.max(...rest.map((node) => node.p95)),
    grouped: rest.length,
  };

  const nameOf = (service) => (kept.has(service) ? service : OTHER_SERVICES);
  const joined = new Map();
  for (const edge of edges) {
    const source = nameOf(edge.source);
    const target = nameOf(edge.target);
    if (source === target) continue;
    const key = `${source}\u0000${target}`;
    const current = joined.get(key);
    if (current) {
      current.calls += edge.calls;
      current.errors += edge.errors;
      current.p95 = Math.max(current.p95, edge.p95);
      current.grouped = true;
    } else {
      joined.set(key, { ...edge, source, target });
    }
  }
  return {
    nodes: [...sorted.slice(0, limit), other],
    edges: [...joined.values()],
    otherCount: rest.length,
  };
}

// Above this many edges, dagre is too slow (seconds to minutes for hundreds of
// services with many links), so the map uses layoutLayers() instead.
export const DAGRE_EDGE_LIMIT = 100;
const NODE_GAP = 24;
const RANK_GAP = 110;
const SUB_COLUMN_GAP = 40;

// Positions from left to right: callers on the left, called services on the
// right. Gives { positions: { service: { x, y } }, edgePoints: { "a->b": [{ x, y }] } }.
export function layoutServiceGraph(nodes, edges) {
  return edges.length <= DAGRE_EDGE_LIMIT ? layoutWithDagre(nodes, edges) : layoutLayers(nodes, edges);
}

// dagre gives edge points that go around the nodes, so an edge does not seem
// to end at a node that it only passes.
export function layoutWithDagre(nodes, edges) {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", nodesep: NODE_GAP, ranksep: RANK_GAP, marginx: 20, marginy: 20 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const node of nodes) graph.setNode(node.service, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const edge of edges) graph.setEdge(edge.source, edge.target);
  dagre.layout(graph);
  const positions = {};
  for (const node of nodes) {
    const point = graph.node(node.service);
    positions[node.service] = { x: point.x - NODE_WIDTH / 2, y: point.y - NODE_HEIGHT / 2 };
  }
  const edgePoints = {};
  for (const edge of edges) {
    const route = graph.edge(edge.source, edge.target);
    if (route?.points) edgePoints[edgeId(edge)] = route.points.map(({ x, y }) => ({ x, y }));
  }
  return { positions, edgePoints };
}

// A fast layout in columns for large maps. It has no edge points: React Flow
// draws each edge as a curve between its two nodes.
// 1. The first column has the services that no other service calls. Each
//    service goes in the column after the nearest service that calls it.
// 2. A few passes sort each column by the mean row of the neighbours in the
//    column before, then in the column after, so lines cross less.
export function layoutLayers(nodes, edges) {
  const names = nodes.map((node) => node.service);
  const known = new Set(names);
  const callers = new Map(names.map((name) => [name, []]));
  const called = new Map(names.map((name) => [name, []]));
  for (const edge of edges) {
    if (edge.source === edge.target || !known.has(edge.source) || !known.has(edge.target)) continue;
    called.get(edge.source).push(edge.target);
    callers.get(edge.target).push(edge.source);
  }

  // Busiest services first, so they lead when there is a choice.
  const bySpans = [...nodes].sort((a, b) => b.spans - a.spans).map((node) => node.service);
  const rank = new Map();
  const walkFrom = (start) => {
    rank.set(start, 0);
    const queue = [start];
    for (let index = 0; index < queue.length; index += 1) {
      const name = queue[index];
      for (const next of called.get(name)) {
        if (!rank.has(next)) {
          rank.set(next, rank.get(name) + 1);
          queue.push(next);
        }
      }
    }
  };
  for (const name of bySpans) if (callers.get(name).length === 0 && !rank.has(name)) walkFrom(name);
  // Services in a loop of calls have no first caller. Start from the busiest.
  for (const name of bySpans) if (!rank.has(name)) walkFrom(name);

  const columns = [];
  for (const name of bySpans) {
    const column = rank.get(name);
    (columns[column] ||= []).push(name);
  }

  const row = new Map();
  const numberRows = () => columns.forEach((column) => column.forEach((name, index) => row.set(name, index)));
  const sortByNeighbours = (column, neighboursOf, neighbourColumn) => {
    const meanRow = new Map(
      column.map((name) => {
        const near = neighboursOf.get(name).filter((other) => rank.get(other) === neighbourColumn);
        return [name, near.length ? near.reduce((sum, other) => sum + row.get(other), 0) / near.length : row.get(name)];
      }),
    );
    column.sort((a, b) => meanRow.get(a) - meanRow.get(b));
  };
  numberRows();
  for (let pass = 0; pass < 4; pass += 1) {
    for (let index = 1; index < columns.length; index += 1) {
      sortByNeighbours(columns[index], callers, index - 1);
      numberRows();
    }
    for (let index = columns.length - 2; index >= 0; index -= 1) {
      sortByNeighbours(columns[index], called, index + 1);
      numberRows();
    }
  }

  // A column with many services is cut into narrow columns side by side, so
  // the map is about as wide as a screen and not one very tall line.
  const maxRows = Math.max(6, Math.ceil(Math.sqrt(nodes.length * 2.3)));
  const tallest = Math.min(maxRows, Math.max(...columns.map((column) => column.length)));
  const positions = {};
  let x = 20;
  for (const column of columns) {
    for (let start = 0; start < column.length; start += maxRows) {
      const part = column.slice(start, start + maxRows);
      const offset = ((tallest - part.length) * (NODE_HEIGHT + NODE_GAP)) / 2;
      part.forEach((name, rowIndex) => {
        positions[name] = { x, y: 20 + offset + rowIndex * (NODE_HEIGHT + NODE_GAP) };
      });
      x += NODE_WIDTH + SUB_COLUMN_GAP;
    }
    x += RANK_GAP - SUB_COLUMN_GAP;
  }
  return { positions, edgePoints: {} };
}

export function edgeId(edge) {
  return `${edge.source}->${edge.target}`;
}

// An SVG path through the points, with smooth bends: each bend is a curve
// between the middles of its two lines.
export function smoothPath(points) {
  if (!points?.length) return "";
  if (points.length < 3) return points.map((point, index) => `${index ? "L" : "M"} ${point.x} ${point.y}`).join(" ");
  let path = `M ${points[0].x} ${points[0].y}`;
  for (let index = 1; index < points.length - 1; index += 1) {
    const point = points[index];
    const next = points[index + 1];
    const middle = { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 };
    path += ` Q ${point.x} ${point.y} ${middle.x} ${middle.y}`;
  }
  const last = points.at(-1);
  return `${path} L ${last.x} ${last.y}`;
}

// The width of an edge line: 1 to 3.5 px, by the number of calls on a log
// scale. Wider lines make a busy map hard to read.
export function edgeWidth(calls, maxCalls) {
  if (!maxCalls || calls <= 0) return 1;
  return 1 + (2.5 * Math.log10(1 + calls)) / Math.log10(1 + maxCalls);
}

// The services that call "service" and the services it calls.
export function neighbours(edges, service) {
  return {
    callers: edges.filter((edge) => edge.target === service).sort((a, b) => b.calls - a.calls),
    called: edges.filter((edge) => edge.source === service).sort((a, b) => b.calls - a.calls),
  };
}

// Below this zoom the text in a node is too small to read. On a large map the
// nodes then show as plain boxes, which makes panning much faster. A smaller
// map keeps its text at every zoom, so a user who zooms out still sees names.
export const TEXT_MIN_ZOOM = 0.45;
export const PLAIN_BOXES_MIN_NODES = 100;

export function showsPlainBoxes(nodeCount, zoom) {
  return nodeCount >= PLAIN_BOXES_MIN_NODES && zoom < TEXT_MIN_ZOOM;
}
