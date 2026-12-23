// Prepares the CHOps backend for a recording: signs in, adds the fake cluster,
// and adds some app data, so the pages are not empty.
import { ADMIN_PASSWORD, ADMIN_USER, BACKEND_URL } from "./settings.js";

// One port for each node of the fake ClickHouse.
const FAKE_PORTS = (process.env.VISUAL_FAKE_PORTS || "8123,8124,8125").split(",").map(Number);
// Each data set has its own cluster in CHOps.
const CLUSTER_NAMES = { normal: "prod-eu", stress: "analytics-eu-west-1-production-cluster-primary" };
// The fake AI provider for the Qurioz chat.
const FAKE_AI_URL = process.env.VISUAL_FAKE_AI_URL || "http://127.0.0.1:11434";

async function callApi(token, method, path, body) {
  const response = await fetch(`${BACKEND_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data };
}

// Each port of the fake ClickHouse is one node. hostName() gives its name.
async function readNodeName(port) {
  const response = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "SELECT hostName()" });
  return (await response.text()).trim();
}

export async function setUpBackend(dataset) {
  if (!ADMIN_PASSWORD) throw new Error("Set VISUAL_ADMIN_PASSWORD to the password of the CHOps super admin.");
  const login = await callApi(null, "POST", "/api/auth", { username: ADMIN_USER, password: ADMIN_PASSWORD });
  if (login.status !== 200 || !login.data.token) {
    throw new Error(`Sign-in failed: ${JSON.stringify(login.data).slice(0, 200)}`);
  }
  const token = login.data.token;

  const clusters = await callApi(token, "GET", "/api/cluster");
  const clusterList = Array.isArray(clusters.data) ? clusters.data : clusters.data?.clusters || [];
  const clusterName = CLUSTER_NAMES[dataset];
  let cluster = clusterList.find((item) => item.name === clusterName);
  if (!cluster) {
    const nodes = [];
    for (const port of FAKE_PORTS) {
      nodes.push({ name: await readNodeName(port), host: "127.0.0.1", port, user: "default", password: "" });
    }
    const created = await callApi(token, "POST", "/api/cluster", { name: clusterName, nodes });
    if (!created.data?.id) throw new Error(`Could not add the cluster: ${JSON.stringify(created.data).slice(0, 300)}`);
    cluster = created.data;
  }

  await addAppData(token, dataset);
  await addOtelSource(token, cluster.id);
  await addQuriozChat(token, cluster.id, cluster.nodes[0].name);
  return { session: login.data, clusterId: cluster.id, nodeName: cluster.nodes[0].name };
}

// A Qurioz chat with one answer, from the fake AI provider (fake-ai/server.py).
// The ClickHouse login of Qurioz (connect) belongs to one sign-in, so it runs
// each time, for the session that the recorder then uses.
async function addQuriozChat(token, clusterId, nodeName) {
  const activeKey = await callApi(token, "GET", "/api/qurioz/api-keys/active");
  if (!activeKey.data?.apiKey?.id) {
    const key = await callApi(token, "POST", "/api/qurioz/api-keys", {
      name: "Local Ollama", provider: "OLLAMA", model: "llama3.1:8b", apiKey: FAKE_AI_URL,
    });
    await callApi(token, "POST", "/api/qurioz/api-keys/select", { keyId: key.data?.id });
  }
  await callApi(token, "POST", "/api/ai/connect", { clusterId, node: nodeName, nodeName, user: "default", password: "" });

  const chats = await callApi(token, "GET", "/api/ai/chats");
  if (chats.data?.chats?.length > 0) return;
  const answer = await callApi(token, "POST", "/api/ai/generate", {
    instruction: "Which users have the most sessions?",
    tables: ["analytics.events"],
    clusterId,
    node: nodeName,
  });
  if (!answer.data?.sql) throw new Error(`Qurioz gave no SQL. Is fake-ai/server.py running? ${JSON.stringify(answer.data).slice(0, 300)}`);
}

// An OTel source for the tables of the OpenTelemetry Collector exporter, which
// seed_otel.py fills. It uses the tables that CHOps finds by itself.
async function addOtelSource(token, clusterId) {
  const sources = await callApi(token, "GET", `/api/otel/sources?clusterId=${clusterId}`);
  const sourceList = Array.isArray(sources.data) ? sources.data : sources.data?.sources || [];
  if (sourceList.length > 0) return;

  const found = await callApi(token, "POST", "/api/otel/sources/detect", { clusterId });
  const exporterTables = (found.data?.suggestions || []).filter(
    (suggestion) => suggestion.provider === "OpenTelemetry Collector exporter" && suggestion.complete,
  );
  const mappings = exporterTables.map((suggestion) => ({
    part: suggestion.part,
    baseMappingId: suggestion.mappingId,
    database: suggestion.database,
    table: suggestion.table,
    fields: suggestion.fields,
  }));
  const source = { name: "otel-collector", queryMode: "cluster", chClusterName: found.data?.suggestedChClusterName, mappings };
  const created = await callApi(token, "POST", "/api/otel/sources", { clusterId, source });
  if (!created.data?.id) throw new Error(`Could not add the OTel source: ${JSON.stringify(created.data).slice(0, 300)}`);
}

// Users and a notification channel. A repeat run gets "already exists", which is fine.
async function addAppData(token, dataset) {
  const userCount = dataset === "stress" ? 40 : 4;
  const roles = ["admin", "editor", "readonly", "editor"];
  for (let index = 0; index < userCount; index++) {
    const username = dataset === "stress" ? `reporting_service_account_${String(index).padStart(2, "0")}` : ["priya", "analyst", "grafana", "ravi"][index];
    await callApi(token, "POST", "/api/users", { username, email: `${username}@example.com`, role: roles[index % roles.length] });
  }
  await callApi(token, "POST", "/api/alerts/channels", {
    name: "dba-email", type: "email", config: { recipients: "dba@example.com" }, enabled: true,
  });
}
