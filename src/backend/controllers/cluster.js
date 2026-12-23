// Copyright (C) 2026 Quantrail™ Data Private Limited
// author -> (kathir Moorthy, kathir dhasan, Praveen kumar)
// Handles multi-cluster management (max 3 clusters, 18 nodes total) with admin-restricted CRUD operations.

import {
  getAllClusters,
  saveClusters,
  MAX_CLUSTERS,
  MAX_TOTAL_NODES,
  maskClusterPasswords,
} from "../services/clusterUtils.js";
import { executeQuery } from "../services/clickhouse.js";
import {
  createTemplateRulesForCluster,
  removeTemplateRulesForCluster,
} from "../services/alertTemplates.js";
import { log } from "../services/logger.js";
import { deleteOtelSourcesOfCluster } from "../services/otelSources.js";

export function listClusters(req, res) {
  res.json(getAllClusters().map(maskClusterPasswords));
}

export async function createCluster(req, res) {
  try {
    const role = req.user?.role;

    if (role !== "superadmin" && role !== "admin") {
      return res.status(403).json({
        error: "Admin access required.",
      });
    }

    const clusters = getAllClusters();

    if (clusters.length >= MAX_CLUSTERS) {
      return res.status(400).json({
        error: `Maximum ${MAX_CLUSTERS} clusters.`,
      });
    }

    const { name, nodes } = req.body;

    if (!name?.trim()) {
      return res.status(400).json({
        error: "Cluster name required.",
      });
    }

    if (
      clusters.some((c) => c.name.toLowerCase() === name.trim().toLowerCase())
    ) {
      return res.status(400).json({
        error: "Cluster name must be unique.",
      });
    }

    const nodeArr = Array.isArray(nodes) ? nodes : [];

    const err = validateNodes(nodeArr, clusters, undefined, req.body?.kind);

    if (err) {
      return res.status(400).json({
        error: err,
      });
    }

    const failedNodes = [];

    for (const node of nodeArr) {
      try {
        await testNodeConnection(node);
      } catch (error) {
        failedNodes.push({
          name: node.name,
          host: node.host,
          port: node.port || 8123,
          error: error.message || "Connection failed.",
        });
      }
    }

    if (failedNodes.length > 0) {
      return res.json({
        success: false,
        error: "One or more nodes failed the connection test.",
        nodes: failedNodes,
      });
    }

    const newCluster = {
      id: `cluster_${Date.now()}`,
      name: name.trim(),
      nodes: nodeArr,
    };

    clusters.push(newCluster);

    saveClusters(clusters);

    // The cluster is saved. A template problem must not fail the request.
    try {
      createTemplateRulesForCluster(newCluster.id);
    } catch (error) {
      log.error("Could not add the alert template rules", {
        error: error.message,
      });
    }

    return res
      .status(201)
      .json({ ...maskClusterPasswords(newCluster), success: true });
  } catch (error) {
    return res.status(500).json({
      error: error.message || "Internal server error",
    });
  }
}

export async function updateCluster(req, res) {
  try {
    const role = req.user?.role;
    if (role !== "superadmin" && role !== "admin") {
      return res.status(403).json({ error: "Admin access required." });
    }

    const clusters = getAllClusters();
    const idx = clusters.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      return res.status(404).json({ error: "Cluster not found." });
    }

    const { name, nodes, chUser, chPassword, endpoint, port, secure } =
      req.body;
    if (name !== undefined) {
      if (!name?.trim()) {
        return res.status(400).json({ error: "Cluster name required." });
      }
      if (
        clusters.some(
          (c, i) =>
            i !== idx && c.name.toLowerCase() === name.trim().toLowerCase(),
        )
      ) {
        return res.status(400).json({ error: "Cluster name must be unique." });
      }
      // Inside the guard: a PUT that sends only `nodes` used to reach
      // name.trim() with name undefined and throw a TypeError, surfacing as a
      // 500 with no useful message.
      clusters[idx].name = name.trim();
    }
    if (nodes !== undefined) {
      // Nodes on a Kubernetes cluster are derived from the installation and rewritten on every
      if (clusters[idx].kind === "k8s") {
        return res.status(400).json({
          error:
            "Nodes on a Kubernetes cluster come from the installation and cannot be edited. Use Refresh to re-read them.",
        });
      }
      const existingNodes = clusters[idx].nodes || [];
      // The client never receives decrypted passwords (see listClusters), so a
      // blank password here means "unchanged" rather than "clear it" - keep the
      // previously stored password for that node.
      //
      // Matched on host:port rather than name. Name is what the user edits, so
      // matching on it meant renaming a node while leaving the password field
      // blank (which the UI tells you to do) silently cleared its password.
      // Host and port identify the same server across a rename.
      const keyOf = (n) => `${n.host}:${n.port || 8123}`;
      const nodeArr = (Array.isArray(nodes) ? nodes : []).map((n) => {
        if (!n.password) {
          const existing =
            existingNodes.find((e) => keyOf(e) === keyOf(n)) ||
            existingNodes.find((e) => e.name === n.name);
          if (existing?.password) return { ...n, password: existing.password };
        }
        return n;
      });
      const err = validateNodes(nodeArr, clusters, idx, clusters[idx].kind);
      if (err) return res.status(400).json({ error: err });

      const failedNodes = [];

      for (const node of nodeArr) {
        try {
          await testNodeConnection(node);
        } catch (error) {
          failedNodes.push({
            name: node.name,
            host: node.host,
            port: node.port || 8123,
            error: error.message || "Connection failed.",
          });
        }
      }
      if (failedNodes.length > 0) {
        return res.json({
          success: false,
          error: "One or more nodes failed the connection test.",
          nodes: failedNodes,
        });
      }

      clusters[idx].nodes = nodeArr;
    }

    if (chUser !== undefined) clusters[idx].chUser = chUser || "default";

    if (chPassword) clusters[idx].chPassword = chPassword;

    if (endpoint !== undefined) {
      if (!endpoint?.trim()) {
        return res
          .status(400)
          .json({ error: "ClickHouse address is required." });
      }
      clusters[idx].endpoint = endpoint.trim();
    }

    if (port !== undefined) {
      const p = Number(port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        return res
          .status(400)
          .json({ error: "Port must be between 1 and 65535." });
      }
      clusters[idx].port = p;
      // Sync port to all nodes. For K8s clusters, this ensures newly discovered nodes
      // get the correct port. For direct clusters, this syncs the cluster-level default.
      if (clusters[idx].nodes?.length) {
        clusters[idx].nodes = clusters[idx].nodes.map((n) => ({
          ...n,
          port: p,
        }));
      }
    }

    if (secure !== undefined) {
      clusters[idx].secure = !!secure;
      // Sync secure flag to all nodes. For K8s clusters, this ensures all nodes use
      // the same TLS setting as the cluster. For direct clusters, this syncs the default.
      if (clusters[idx].nodes?.length) {
        clusters[idx].nodes = clusters[idx].nodes.map((n) => ({
          ...n,
          secure: !!secure,
        }));
      }
    }

    saveClusters(clusters);

    const result = maskClusterPasswords(clusters[idx]);
    const consistency = validateClusterNodeConsistency(clusters[idx]);
    if (consistency?.warning) {
      result._warning = consistency.details;
    }
    res.json({ ...result, success: true });
  } catch (error) {
    res.status(500).json({ error: error.message || "Internal server error" });
  }
}

export function deleteCluster(req, res) {
  try {
    const role = req.user?.role;
    if (role !== "superadmin" && role !== "admin")
      return res.status(403).json({ error: "Admin access required." });

    const clusters = getAllClusters();
    const filtered = clusters.filter((c) => c.id !== req.params.id);
    if (filtered.length === clusters.length)
      return res.status(404).json({ error: "Cluster not found." });

    saveClusters(filtered);
    try {
      removeTemplateRulesForCluster(req.params.id);
    } catch (error) {
      log.error("Could not remove the alert template rules", {
        error: error.message,
      });
    }
    try {
      deleteOtelSourcesOfCluster(req.params.id);
    } catch (error) {
      log.error("Could not remove the OTel sources", { error: error.message });
    }
    res.json({ deleted: true });
  } catch (error) {
    res.status(500).json({ error: error.message || "Internal server error" });
  }
}

export async function testConnection(req, res) {
  const role = req.user?.role;
  if (role !== "superadmin" && role !== "admin") {
    return res.status(403).json({ error: "Admin access required." });
  }

  const { host, port, user, password, secure } = req.body;
  if (!host) return res.status(400).json({ error: "Host required." });

  const targetPort = port || 8123;

  // A node that is already saved is matched against the stored configuration.
  // Two reasons. The browser no longer holds decrypted passwords, so testing a
  // saved node has to resolve the stored one server-side or it authenticates
  // with a blank password and always fails. And matching bounds this endpoint
  // to hosts an admin has already configured, so it cannot be used to probe
  // arbitrary internal addresses.
  const stored = getAllClusters()
    .flatMap((c) => c.nodes || [])
    .find((n) => n.host === host && (n.port || 8123) === targetPort);

  // An unsaved node is still testable - that is the point of Test before Save -
  // but it must carry its own credentials, and it never reaches the store.
  if (!stored && password === undefined) {
    return res.status(400).json({
      error: "Enter a password to test a node that has not been saved yet.",
    });
  }

  const resolvedUser = user || stored?.user || "default";
  const resolvedPassword =
    password !== undefined && password !== ""
      ? password
      : (stored?.password ?? "");
  const resolvedSecure = secure !== undefined ? !!secure : !!stored?.secure;

  try {
    const result = await executeQuery({
      host,
      port: targetPort,
      user: resolvedUser,
      password: resolvedPassword,
      secure: resolvedSecure,
      timeoutMs: 10000,
      sql: "SELECT version() AS version, uptime() AS uptime",
    });

    res.json({
      ok: true,
      version: result.rows?.[0]?.version,
      uptime: result.rows?.[0]?.uptime,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
}

function validateNodes(nodes, allClusters, excludeIdx, kind) {
  if (!Array.isArray(nodes)) return null;
  if (nodes?.length === 0)
    return `No nodes found. Add at least one node before creating the cluster.`;
  const missing = nodes.find((n) => !n.name?.trim());
  if (missing) return "Node Name is required for all nodes.";
  const names = nodes.map((n) => n.name.trim().toLowerCase());
  if (new Set(names).size !== names.length)
    return "Node names must be unique within a cluster.";

  // Check total node count across all clusters.
  const otherNodes = allClusters.reduce(
    (sum, c, i) =>
      sum + (i === excludeIdx || c.kind === "k8s" ? 0 : c.nodes?.length || 0),
    0,
  );
  if (kind !== "k8s" && otherNodes + nodes.length > MAX_TOTAL_NODES)
    return `Maximum ${MAX_TOTAL_NODES} total nodes across all clusters.`;

  return null;
}

function validateClusterNodeConsistency(cluster) {
  if (!cluster?.nodes?.length) return null;
  const clusterPort = cluster.port ?? 8123;
  const clusterSecure = !!cluster.secure;

  const inconsistentNodes = cluster.nodes.filter(
    (n) => (n.port ?? 8123) !== clusterPort || !!n.secure !== clusterSecure,
  );

  if (inconsistentNodes.length > 0) {
    const details = inconsistentNodes
      .map(
        (n) =>
          `${n.name} (port ${n.port ?? 8123}, ${n.secure ? "TLS" : "no TLS"})`,
      )
      .join(", ");
    return {
      warning: "Cluster-node configuration mismatch detected",
      details: `Cluster uses port ${clusterPort} (${clusterSecure ? "TLS" : "no TLS"}), but nodes ${details} differ. This can cause connection failures.`,
    };
  }

  return null;
}

export async function testNodeConnection(node) {
  const result = await executeQuery({
    host: node.host,
    port: node.port || 8123,
    user: node.user || "default",
    password: node.password || "",
    secure: !!node.secure,
    timeoutMs: 10000,
    sql: "SELECT version() AS version, uptime() AS uptime",
  });

  return {
    ok: true,
    version: result.rows?.[0]?.version,
    uptime: result.rows?.[0]?.uptime,
  };
}
