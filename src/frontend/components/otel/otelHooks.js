// SPDX-License-Identifier: Apache-2.0
// otelHooks.js - hooks that more than one OTel page uses.

import { useEffect, useState } from "react";
import { apiFetch } from "../../utils/api.js";

// A number that changes when the theme changes. Charts use it as a React key,
// so ECharts draws them again with the colors of the new theme.
export function useThemeKey() {
  const [key, setKey] = useState(0);
  useEffect(() => {
    const observer = new MutationObserver(() => setKey((value) => value + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return key;
}

const SOURCE_KEY = "chops_otel_source";

export function rememberSource(id) {
  try {
    localStorage.setItem(SOURCE_KEY, String(id));
  } catch {
    // Without storage the page starts with the first source.
  }
}

export function rememberedSource() {
  try {
    return localStorage.getItem(SOURCE_KEY);
  } catch {
    return null;
  }
}

// The OTel sources of the cluster that have a table of the given part, and
// the model (field names and limits). "error" is the text of a failed load.
export function useOtelSources(clusterId, part) {
  const [state, setState] = useState({ model: null, sources: null, error: null });
  useEffect(() => {
    if (!clusterId) return undefined;
    let cancelled = false;
    Promise.all([apiFetch("/api/otel/model"), apiFetch(`/api/otel/sources?clusterId=${encodeURIComponent(clusterId)}`)])
      .then(([model, sources]) => {
        if (cancelled) return;
        // "metrics" also takes the parts "metrics.gauge", "metrics.sum" and so on.
        const hasPart = (mapping) => mapping.part === part || mapping.part.startsWith(`${part}.`);
        const withPart = sources.filter((source) => source.mappings.some(hasPart));
        setState({ model, sources: withPart, allSources: sources, error: null });
      })
      .catch((error) => !cancelled && setState({ model: null, sources: [], error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [clusterId, part]);
  return state;
}

// The source to show: the one in the URL, else the last one used, else the first.
export function pickSource(sources, urlSourceId) {
  if (!sources?.length) return null;
  return (
    sources.find((source) => source.id === urlSourceId) ||
    sources.find((source) => String(source.id) === rememberedSource()) ||
    sources[0]
  );
}
