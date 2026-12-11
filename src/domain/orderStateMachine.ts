// The fulfilment lifecycle of ONE sub-order (one vendor, one delivery). Who may move it where lives
// here and nowhere else; every route that changes a status goes through `assertTransition`.

export const ORDER_STATUSES = [
  "PENDING_PAYMENT",
  "PAID",
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "DELIVERED",
  "COMPLETED",
  "CANCELLED",
  "FAILED_DELIVERY",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** SYSTEM is the platform itself: the payment webhook, the expiry sweeper, the completion after the hold. */
export type Actor = "SYSTEM" | "CUSTOMER" | "VENDOR" | "ADMIN" | "HANDLER";

/** How the goods reach the customer. PICKUP: the customer collects from the store and no handler or delivery fee is involved. */
export const FULFILMENTS = ["DELIVERY", "PICKUP"] as const;
export type Fulfilment = (typeof FULFILMENTS)[number];

interface Rule {
  from: OrderStatus;
  to: OrderStatus;
  actors: Actor[];
  /** When set, the move only applies to that kind of fulfilment. */
  only?: Fulfilment;
}

const RULES: Rule[] = [
  { from: "PENDING_PAYMENT", to: "PAID", actors: ["SYSTEM"] },
  { from: "PENDING_PAYMENT", to: "CANCELLED", actors: ["SYSTEM", "CUSTOMER"] },
  { from: "PAID", to: "READY_FOR_PICKUP", actors: ["VENDOR"] },
  { from: "PAID", to: "CANCELLED", actors: ["ADMIN"] },
  { from: "READY_FOR_PICKUP", to: "PICKED_UP", actors: ["HANDLER"], only: "DELIVERY" },
  { from: "READY_FOR_PICKUP", to: "CANCELLED", actors: ["ADMIN"] },
  // The customer collects it from the store: the vendor records that the goods were handed over. This starts the earnings hold.
  { from: "READY_FOR_PICKUP", to: "DELIVERED", actors: ["VENDOR"], only: "PICKUP" },
  { from: "PICKED_UP", to: "DELIVERED", actors: ["HANDLER"], only: "DELIVERY" },
  { from: "PICKED_UP", to: "FAILED_DELIVERY", actors: ["HANDLER"], only: "DELIVERY" },
  { from: "FAILED_DELIVERY", to: "PICKED_UP", actors: ["ADMIN"], only: "DELIVERY" }, // retry the delivery
  { from: "FAILED_DELIVERY", to: "CANCELLED", actors: ["ADMIN"] },
  { from: "DELIVERED", to: "COMPLETED", actors: ["SYSTEM"] }, // when the hold after deliveredAt ends
];

export const TERMINAL: OrderStatus[] = ["COMPLETED", "CANCELLED"];

export function canTransition(from: OrderStatus, to: OrderStatus, actor: Actor, fulfilment: Fulfilment = "DELIVERY"): boolean {
  return RULES.some((r) => r.from === from && r.to === to && r.actors.includes(actor) && (!r.only || r.only === fulfilment));
}

/** Every status a given actor could move a sub-order to from `from`. */
export function allowedNext(from: OrderStatus, actor: Actor, fulfilment: Fulfilment = "DELIVERY"): OrderStatus[] {
  return RULES.filter((r) => r.from === from && r.actors.includes(actor) && (!r.only || r.only === fulfilment)).map((r) => r.to);
}

export class TransitionError extends Error {
  constructor(
    public from: OrderStatus,
    public to: OrderStatus,
    public actor: Actor,
  ) {
    super(`${actor} cannot move an order from ${from} to ${to}`);
    this.name = "TransitionError";
  }
}

export function assertTransition(from: OrderStatus, to: OrderStatus, actor: Actor, fulfilment: Fulfilment = "DELIVERY"): void {
  if (!canTransition(from, to, actor, fulfilment)) throw new TransitionError(from, to, actor);
}
