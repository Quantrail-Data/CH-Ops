// MainLayout.jsx - CHOps dashboard shell with routing and lazy loading
// Contributors -> kathir Moorthy, kathir dhasan
// Copyright (C) 2026 Quantrail™ Data Private Limited

import { useState, useCallback, lazy, Suspense, useMemo, useRef } from "react";
import {
  HashRouter,
  Routes,
  Route,
  Navigate,
  useNavigate,
  useLocation,
  matchPath,
} from "react-router-dom";
import Navbar from "./Navbar.jsx";
import Sidebar from "./Sidebar.jsx";
import AppBackground from "./AppBackground.jsx";
import GlobalSearch from "./GlobalSearch.jsx";
import BugReportButton from "./BugReportButton.jsx";
import { ToastProvider } from "./Toast.jsx";
import AlertMarquee from "./AlertMarquee.jsx";
import ErrorBoundary from "./ErrorBoundary.jsx";
import { useLiveOverview } from "../overview/useLiveOverview.js";
import MiniErrorClusterConnected from "../common/MiniErrorClusterConnected.jsx";

// Core lazy-loaded page components
const ClusterOverview = lazy(() => import("../overview/ClusterOverview.jsx"));
const DailySummary = lazy(() => import("../overview/DailySummary.jsx"));
const QueriesSection = lazy(() => import("../queries/QueriesSection.jsx"));
const TablesAndParts = lazy(() => import("../tables/TablesAndParts.jsx"));
const MergesMutations = lazy(() => import("../merges/MergesMutations.jsx"));
const DistributedDDL = lazy(() => import("../overview/DistributedDDL.jsx"));
const SqlEditorPage = lazy(() => import("../editor/SqlEditorPage.jsx"));
const QueryProfiler = lazy(() => import("../profiler/QueryProfiler.jsx"));
const ProcessorsProfile = lazy(
  () => import("../profiler/ProcessorsProfile.jsx"),
);
const QueryMetrics = lazy(() => import("../profiler/QueryMetrics.jsx"));
const CrashLog = lazy(() => import("../logs/CrashLog.jsx"));
const ErrorLog = lazy(() => import("../logs/ErrorLog.jsx"));
const TextLog = lazy(() => import("../logs/TextLog.jsx"));
const SessionLog = lazy(() => import("../logs/SessionLog.jsx"));
const MonitoringDashboards = lazy(
  () => import("../monitoring/MonitoringDashboards.jsx"),
);
const Playback = lazy(() => import("../monitoring/Playback.jsx"));
const MemoryAllocator = lazy(() => import("../monitoring/MemoryAllocator.jsx"));
const AlertRules = lazy(() => import("../alerting/AlertRules.jsx"));
const NotificationChannels = lazy(
  () => import("../admin/NotificationChannels.jsx"),
);
const TrustedCas = lazy(() => import("../admin/TrustedCas.jsx"));
const OtelSources = lazy(() => import("../otel/OtelSources.jsx"));
const OtelStorage = lazy(() => import("../otel/OtelStorage.jsx"));
const OtelTraces = lazy(() => import("../otel/OtelTraces.jsx"));
const ServiceMap = lazy(() => import("../otel/ServiceMap.jsx"));
const QueryTrace = lazy(() => import("../otel/QueryTrace.jsx"));
const OtelLogs = lazy(() => import("../otel/OtelLogs.jsx"));
const OtelMetrics = lazy(() => import("../otel/OtelMetrics.jsx"));
const OtelExceptions = lazy(() => import("../otel/OtelExceptions.jsx"));
const OtelSetup = lazy(() => import("../otel/OtelSetup.jsx"));
const AppConfig = lazy(() => import("../admin/AppConfig.jsx"));
const RbacViewGrants = lazy(() => import("../rbac/RbacViewGrants.jsx"));
const RbacUsers = lazy(() => import("../rbac/RbacUsers.jsx"));
const RbacRoles = lazy(() => import("../rbac/RbacRoles.jsx"));
const RbacProfiles = lazy(() => import("../rbac/RbacProfiles.jsx"));
const SchemaVisualizer = lazy(() => import("../schema/SchemaVisualizer.jsx"));
const SecondaryIndexes = lazy(() => import("../indexes/SecondaryIndexes.jsx"));
const Projections = lazy(() => import("../indexes/Projections.jsx"));
const CreateIndex = lazy(() => import("../indexes/CreateIndex.jsx"));
const ChartBuilder = lazy(() => import("../dashboards/ChartBuilder.jsx"));
const DashboardView = lazy(() => import("../dashboards/DashboardView.jsx"));
const AllCharts = lazy(() => import("../dashboards/AllCharts.jsx"));
const DataLifecycle = lazy(() => import("../backups/DataLifecycle.jsx"));
const StorageProfiles = lazy(() => import("../backups/StorageProfiles.jsx"));
const UserManagement = lazy(() => import("../admin/UserManagement.jsx"));
const ClusterManagement = lazy(() => import("../admin/ClusterManagement.jsx"));
const AppDataBackup = lazy(() => import("../admin/AppDataBackup.jsx"));
const ApiManagement = lazy(() => import("../admin/ApiManagement.jsx"));
const QuriozChatComponent = lazy(
  () => import("../qurioz/QuriozChatComponent.jsx"),
);
const QueuesPage = lazy(() => import("../queues/QueuesPage.jsx"));
const SchemaStudio = lazy(() => import("../schema-studio/SchemaStudio.jsx"));
const KubernetesInsightPage = lazy(
  () => import("../kubernetes/KubernetesInsightPage.jsx"),
);
const HomePage = lazy(() => import("../home/HomePage.jsx"));

const CORE_ROUTES = [
  ["home", HomePage],
  ["overview/cluster", ClusterOverview],
  ["overview/summary", DailySummary],
  ["overview/queries/:tab?", QueriesSection],
  ["overview/parts", TablesAndParts],
  ["overview/operations", MergesMutations],
  ["overview/ddl", DistributedDDL],
  ["overview/queues", QueuesPage],
  ["overview/kubernetes", KubernetesInsightPage],
  ["editor/query", SqlEditorPage],
  ["tools/profiler", QueryProfiler],
  ["tools/pipeline", ProcessorsProfile],
  ["tools/metrics", QueryMetrics],
  ["tools/qurioz", QuriozChatComponent],
  ["tools/schema-studio", SchemaStudio],
  ["logs/crash/:tab?", CrashLog],
  ["logs/error/:tab?", ErrorLog],
  ["logs/text/:tab?", TextLog],
  ["logs/session/:tab?", SessionLog],
  ["monitoring/dashboards/:tab?", MonitoringDashboards],
  ["monitoring/playback", Playback],
  ["monitoring/allocator", MemoryAllocator],
  ["alerting/rules", AlertRules],
  ["rbac/view/:tab?", RbacViewGrants],
  ["rbac/users/:tab?", RbacUsers],
  ["rbac/roles/:tab?", RbacRoles],
  ["rbac/profiles/:tab?", RbacProfiles],
  ["indexes/visualizer", SchemaVisualizer],
  ["indexes/secondary", SecondaryIndexes],
  ["indexes/projections/:tab?", Projections],
  ["indexes/create/:tab?", CreateIndex],
  ["custom/dashboards", DashboardView],
  ["backups/lifecycle/:tab?", DataLifecycle],
  ["admin/profiles", StorageProfiles],
  ["admin/users", UserManagement],
  ["admin/cluster", ClusterManagement],
  ["admin/app-backup", AppDataBackup],
  ["admin/api-management", ApiManagement],
  ["admin/channels", NotificationChannels],
  ["admin/trusted-cas", TrustedCas],
  ["admin/otel-sources", OtelSources],
  ["otel/traces", OtelTraces],
  ["otel/traces/:traceId", OtelTraces],
  ["otel/logs", OtelLogs],
  ["otel/metrics", OtelMetrics],
  ["otel/exceptions", OtelExceptions],
  ["otel/setup", OtelSetup],
  ["otel/service-map", ServiceMap],
  ["otel/query-trace", QueryTrace],
  ["otel/storage", OtelStorage],
  ["admin/app-config", AppConfig],
  ["/qurioz", QuriozChatComponent],
  ["/qurioz/:session_id?", QuriozChatComponent],
];

function MainLayoutInner() {
  const navigate = useNavigate();
  const location = useLocation();
  const route = location.pathname.replace(/^\//, "") || "home";
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editChart, setEditChart] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);

  const mainRef = useRef();

  const livestate = useLiveOverview();

  // eslint-disable-next-line no-unused-vars -- tests/frontend/sidebar-routing.test.js checks this line.
  const isEditorRoute = route.includes("qurioz");

  const isClusterConfig = route?.includes("cluster");

  const isAdminConfig = route?.includes("admin");

  const allRoutes = useMemo(() => [...CORE_ROUTES], []);
  // The route pattern of the open page, for example "rbac/view/:tab?". It
  // stays the same when only the tab changes, so the page fade-in plays only
  // when another page opens.
  const pagePattern =
    allRoutes.map(([path]) => path).find((path) => matchPath("/" + path, location.pathname)) || route;

  const handleRefresh = useCallback(() => {
    setRefreshKey((k) => k + 1);
  }, []);

  function handleNavigate(r) {
    navigate("/" + r);
    if (!r.startsWith("editor/")) setSidebarCollapsed(false);
  }

  function ScrollBottomAuto() {
    mainRef?.current?.scrollTo({
      top: mainRef?.current?.scrollHeight,
      behavior: "smooth",
    });
  }

  const fallback = (
    <div className="empty-state">
      <span className="loading-spinner"></span>
    </div>
  );

  return (
    <ToastProvider>
      {/* Style guide shell: a full-height sidebar (brand, cluster, nav) beside
          a column holding the top bar (breadcrumb, search, node, account),
          the page and the footer. */}
      <div className="app-shell">
        <Sidebar
          currentRoute={route}
          onNavigate={handleNavigate}
          collapsed={sidebarCollapsed}
          forceCollapsed={false}
          onToggle={() => setSidebarCollapsed((v) => !v)}
          onRefresh={handleRefresh}
        />
        <div className="app-column">
        <Navbar
          route={route}
          onRefresh={handleRefresh}
          onOpenSearch={() => setSearchOpen(true)}
        />
        <AlertMarquee />
        <div className="app-body">
          <AppBackground />
          <main
            className="app-main"
            ref={mainRef}
            style={route === "editor/query" ? { padding: "0px" } : {}}
          >
            <ErrorBoundary>
              <Suspense fallback={fallback}>
                {/* A short fade-in when a page opens (after Magic UI Blur Fade). */}
                <div key={pagePattern} className="page-enter">
                <Routes>
                  {allRoutes.map(([path, Comp]) => (
                    <Route
                      key={path}
                      path={path}
                      element={
                        <Comp
                          key={refreshKey}
                          sidebar={sidebarCollapsed}
                          ScrollBottomAuto={ScrollBottomAuto}
                          mainRef={mainRef}
                        />
                      }
                    />
                  ))}
                  <Route
                    path="custom/builder"
                    element={
                      <ChartBuilder
                        key={refreshKey}
                        editChart={editChart}
                        onEditDone={() => {
                          setEditChart(null);
                          setRefreshKey((k) => k + 1);
                        }}
                      />
                    }
                  />
                  <Route
                    path="custom/charts"
                    element={
                      <AllCharts
                        key={refreshKey}
                        onEdit={(chart) => {
                          setEditChart(chart);
                          navigate("/custom/builder");
                        }}
                      />
                    }
                  />
                  <Route path="/" element={<Navigate to="/home" replace />} />
                  {/* Channels moved to Administration. Keep old links working. */}
                  <Route
                    path="alerting/channels"
                    element={<Navigate to="/admin/channels" replace />}
                  />
                  <Route path="*" element={<Navigate to="/home" replace />} />
                </Routes>
                </div>
              </Suspense>
            </ErrorBoundary>
            {livestate?.isNotConnectedClusterNode() &&
              !isClusterConfig &&
              !isAdminConfig && (
                <MiniErrorClusterConnected
                  title={"No Cluster Connected"}
                  message={
                    "Connect a ClickHouse cluster to view nodes, queries, and real-time performance metrics"
                  }
                />
              )}
          </main>
        </div>
        <div
          className="copyright-footer"
          style={{ paddingLeft: route === "/qurioz" && "15%" }}
        >
          Copyright &copy; 2026 Quantrail™ Data Private Limited. All rights
          reserved.
          <span className="app-version-badge">
            v{typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "?"}
          </span>
        </div>
        </div>
        <GlobalSearch
          open={searchOpen}
          onOpen={() => setSearchOpen(true)}
          onClose={() => setSearchOpen(false)}
          onNavigate={handleNavigate}
        />
        <BugReportButton />
      </div>
    </ToastProvider>
  );
}

export default function MainLayout() {
  return (
    <HashRouter>
      <MainLayoutInner />
    </HashRouter>
  );
}
