import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useProjects } from "./useProjects";

const fixtures = vi.hoisted(() => ({ queryFn: null as null | (() => Promise<unknown>) }));

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryFn: () => Promise<unknown> }) => {
    fixtures.queryFn = options.queryFn;
    return { data: undefined, isLoading: false };
  },
  useMutation: () => ({ mutateAsync: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

vi.mock("@/lib/api/projects", () => ({
  fetchProjects: async () => [{ id: "project-1", title: "Projeto", parent_id: null }],
  createProject: vi.fn(),
  updateProject: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const filters: Record<string, string> = {};
      const chain = {
        select: () => chain,
        eq: (key: string, value: string) => { filters[key] = value; return chain; },
        in: async () => ({
          error: null,
          data: table === "tasks"
            ? [{ id: "task-1", status: "done" }, { id: "task-2", status: "todo" }]
            : filters.source_type === "project"
              ? [{ source_id: "project-1", target_id: "task-1" }]
              : [
                { source_id: "task-1", target_id: "project-1" },
                { source_id: "task-2", target_id: "project-1" },
              ],
        }),
      };
      return chain;
    },
  },
}));

describe("project progress from bidirectional links", () => {
  it("counts an incoming task and a duplicate reverse link once: 1 of 2 completed = 50%", async () => {
    renderHook(() => useProjects());
    const queryFn = fixtures.queryFn;
    if (!queryFn) throw new Error("Project query was not registered");
    const result = await queryFn() as { tree: { totalTasksRecursive: number; doneTasksRecursive: number; progressPercent: number }[] };
    expect(result.tree[0].totalTasksRecursive).toBe(2);
    expect(result.tree[0].doneTasksRecursive).toBe(1);
    expect(result.tree[0].progressPercent).toBe(50);
  });
});