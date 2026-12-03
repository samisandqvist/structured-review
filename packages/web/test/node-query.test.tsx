import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, it, expect, vi, afterEach } from "vitest";
import { api } from "../src/api/client.js";
import { useNode } from "../src/api/hooks.js";

type NodeResponse = Awaited<ReturnType<typeof api.getNode>>;
const response = (id: string) => ({ node: { id, label: id } }) as unknown as NodeResponse;

afterEach(() => vi.restoreAllMocks());

function Probe({ nodeId }: { nodeId: string | null }) {
  const { data } = useNode("s1", nodeId);
  return <span data-testid="shown">{data ? data.node.label : "nothing"}</span>;
}

describe("useNode", () => {
  it("keeps the node it had until the next one arrives, and none without a selection", async () => {
    let deliver: (value: NodeResponse) => void = () => {};
    const pending = new Promise<NodeResponse>((resolve) => (deliver = resolve));
    vi.spyOn(api, "getNode").mockImplementation((_session, id) =>
      id === "n-a" ? Promise.resolve(response("n-a")) : pending,
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = (nodeId: string | null) => (
      <QueryClientProvider client={client}>
        <Probe nodeId={nodeId} />
      </QueryClientProvider>
    );
    const view = render(page(null));
    expect(screen.getByTestId("shown")).toHaveTextContent("nothing");
    view.rerender(page("n-a"));
    await waitFor(() => expect(screen.getByTestId("shown")).toHaveTextContent("n-a"));
    view.rerender(page("n-b"));
    expect(screen.getByTestId("shown")).toHaveTextContent("n-a");
    deliver(response("n-b"));
    await waitFor(() => expect(screen.getByTestId("shown")).toHaveTextContent("n-b"));
    view.rerender(page(null));
    expect(screen.getByTestId("shown")).toHaveTextContent("nothing");
  });
});
