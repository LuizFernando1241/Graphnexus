import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { useMemo, useEffect } from "react";
import { createAccountPersister } from "@/lib/scopedCache";
import {
  createBrowserRouter,
  RouterProvider,
} from "react-router-dom";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AppLayout } from "@/components/AppLayout";
import { OfflineBanner } from "@/components/OfflineBanner";
import Dashboard from "@/pages/Dashboard";
import Notes from "@/pages/Notes";
import NoteDetail from "@/pages/NoteDetail";
import Tasks from "@/pages/Tasks";
import TaskDetail from "@/pages/TaskDetail";
import Projects from "@/pages/Projects";
import ProjectDetail from "@/pages/ProjectDetail";
import Graph from "@/pages/Graph";
import Archive from "@/pages/Archive";
import { Navigate } from "react-router-dom";
import Settings from "@/pages/Settings";
import Suggestions from "@/pages/Suggestions";
import Login from "@/pages/Login";
import Signup from "@/pages/Signup";
import NotFound from "@/pages/NotFound";

function newQueryClient() { return new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 1000 * 60 * 60 * 24 * 7, // 7 days
      staleTime: 1000 * 60 * 5, // 5 min
      retry: (failureCount, error) => {
        // Don't retry when offline
        if (!navigator.onLine) return false;
        return failureCount < 3;
      },
    },
  },
});

}

const router = createBrowserRouter([
  { path: "/login", element: <Login /> },
  { path: "/signup", element: <Signup /> },
  {
    element: <ProtectedRoute />,
    children: [
      {
        element: <AppLayout />,
        children: [
          { path: "/", element: <Dashboard /> },
          { path: "/notes", element: <Notes /> },
          { path: "/notes/:id", element: <NoteDetail /> },
          { path: "/tasks", element: <Tasks /> },
          { path: "/tasks/:id", element: <TaskDetail /> },
          { path: "/projects", element: <Projects /> },
          { path: "/projects/:id", element: <ProjectDetail /> },
          { path: "/graph", element: <Graph /> },
          { path: "/archive", element: <Archive /> },
          { path: "/import", element: <Navigate to="/notes" replace /> },
          { path: "/radar/*", element: <Navigate to="/" replace /> },
          { path: "/suggestions", element: <Suggestions /> },
          { path: "/settings", element: <Settings /> },
        ],
      },
    ],
  },
  { path: "*", element: <NotFound /> },
]);

function AccountQueries() {
  const { user, loading } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useMemo(() => newQueryClient(), [userId]);
  const persister = useMemo(() => userId ? createAccountPersister(userId) : null, [userId]);
  useEffect(() => () => { void queryClient.cancelQueries(); queryClient.clear(); }, [queryClient]);
  if (loading) return null;
  const content = <TooltipProvider><Sonner /><OfflineBanner /><RouterProvider router={router} /></TooltipProvider>;
  return persister
    ? <PersistQueryClientProvider key={userId} client={queryClient} persistOptions={{ persister, maxAge: 1000 * 60 * 60 * 24 * 7 }}>{content}</PersistQueryClientProvider>
    : <QueryClientProvider client={queryClient}>{content}</QueryClientProvider>;
}
const App = () => <AuthProvider><AccountQueries /></AuthProvider>;
export default App;
