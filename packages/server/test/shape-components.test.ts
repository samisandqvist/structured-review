import { describe, it, expect } from "vitest";
import { parseMapModel } from "../src/map/model.js";
import { componentsOfModel } from "../src/map/shape-components.js";

const { model, issues } = parseMapModel({
  title: "Platform",
  components: [
    { id: "orders", name: "Orders", parent: null, paths: ["orders/"], meaning: "Takes orders" },
    { id: "orders.api", name: "Intake", parent: "orders", paths: ["orders/src/api/"], meaning: "Accepts orders" },
    { id: "orders.store", name: "Order book", parent: "orders", paths: ["orders/src/store/"], meaning: "" },
    { id: "shop", name: "Shop", parent: null, external: true, meaning: "Places orders" },
    { id: "ledger", name: "Ledger", parent: null, external: true, meaning: "Books payments" },
  ],
  interfaces: [
    {
      id: "order-intake",
      name: "Order intake",
      provider: "orders",
      requirers: ["shop"],
      kind: "http",
      meaning: "POST /orders",
      evidence: ["orders/src/api/routes.ts", "orders/src/api/dto.ts", "orders/openapi.yaml"],
    },
    {
      id: "order-status",
      name: "Order status",
      provider: "orders",
      requirers: ["shop", "ledger"],
      kind: "http",
      meaning: "GET /orders/:id",
      evidence: ["orders/src/api/status.ts"],
    },
    {
      id: "payments",
      name: "Payments",
      provider: "ledger",
      requirers: ["orders"],
      kind: "http",
      meaning: "The ledger's payment API",
      evidence: ["orders/src/store/ledger-client.ts"],
    },
    {
      id: "order-book",
      name: "Order book",
      provider: "orders.store",
      requirers: ["orders.api"],
      meaning: "r",
      bind: ["save"],
    },
  ],
});

describe("componentsOfModel", () => {
  const { components, ownerOf } = componentsOfModel(model);
  const byId = new Map(components.map((c) => [c.id, c]));

  it("reads the fixture model", () => {
    expect(issues).toEqual([]);
  });

  it("lists every component with its meaning and the components it is part of", () => {
    expect(components.map((c) => c.id)).toEqual(["orders", "orders.api", "orders.store", "shop", "ledger"]);
    expect(byId.get("orders.api")).toMatchObject({
      description: "Accepts orders",
      within: ["orders"],
      criticality: "normal",
    });
    expect(byId.get("orders")).toMatchObject({ description: "Takes orders", within: [] });
    expect(byId.get("orders.store")).not.toHaveProperty("description");
  });

  it("gives the part that holds an interface's evidence the interface as a contract", () => {
    expect(byId.get("orders.api")!.contracts).toEqual([
      { kind: "Order intake (http)", paths: ["orders/src/api/routes.ts", "orders/src/api/dto.ts"] },
      { kind: "Order status (http)", paths: ["orders/src/api/status.ts"] },
    ]);
    expect(byId.get("orders")!.contracts).toEqual([{ kind: "Order intake (http)", paths: ["orders/openapi.yaml"] }]);
  });

  it("lists the requirers of those interfaces as consumers, once each", () => {
    expect(byId.get("orders.api")!.consumers).toEqual(["shop", "ledger"]);
    expect(byId.get("orders")!.consumers).toEqual(["shop"]);
  });

  it("leaves out evidence on the requiring side and interfaces bound to symbols", () => {
    expect(byId.get("orders.store")).toMatchObject({ contracts: [], consumers: [] });
  });

  it("owns a file by the deepest part that claims it", () => {
    expect(ownerOf("orders/src/api/routes.ts")).toBe("orders.api");
    expect(ownerOf("orders/README.md")).toBe("orders");
    expect(ownerOf("web/index.ts")).toBeUndefined();
  });
});
