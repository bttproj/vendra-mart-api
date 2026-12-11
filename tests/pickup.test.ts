import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Order } from "../src/models/Order.js";
import { Settings } from "../src/models/Settings.js";
import { SubOrder } from "../src/models/SubOrder.js";
import { allowedNext, canTransition } from "../src/domain/orderStateMachine.js";
import { autoAssignWaiting } from "../src/modules/orders/autoAssign.js";
import { clearDb, loginToken, quoteReq, seedReferenceData, startDb, stopDb } from "./helpers.js";
import { asUser, createAdmin, createHandler } from "./fulfilmentHelpers.js";
import { chargeSuccess, placeOrderReq, sendWebhook, twoVendorScenario } from "./paymentHelpers.js";

beforeAll(startDb);
afterAll(stopDb);
beforeEach(async () => {
  await clearDb();
  await seedReferenceData();
});

const switchPickup = (on: boolean) => Settings.updateOne({ key: "singleton" }, { pickupEnabled: on }, { upsert: true });

describe("the pickup option switch", () => {
  it("is off by default, and only a super admin can switch it", async () => {
    const admin = await createAdmin();
    const s = await twoVendorScenario();
    expect((await asUser(s.customer.bearer).get("/checkout/options")).body.data.pickupEnabled).toBe(false);

    expect((await asUser(s.customer.bearer).put("/admin/deliveries/pickup", { pickupEnabled: true })).status).toBe(403);
    const res = await asUser(admin.bearer).put("/admin/deliveries/pickup", { pickupEnabled: true });
    expect(res.status).toBe(200);
    expect((await asUser(s.customer.bearer).get("/checkout/options")).body.data.pickupEnabled).toBe(true);
    expect((await asUser(admin.bearer).get("/admin/deliveries")).body.data.pickupEnabled).toBe(true);

    await asUser(admin.bearer).put("/admin/deliveries/pickup", { pickupEnabled: false });
    expect((await asUser(s.customer.bearer).get("/checkout/options")).body.data.pickupEnabled).toBe(false);
  });
});

describe("pickup at checkout", () => {
  it("is refused while the switch is off", async () => {
    const s = await twoVendorScenario();
    const quote = await quoteReq(s.customer.bearer, { items: s.items, fulfilment: "PICKUP" });
    expect(quote.status).toBe(422);
    const order = await placeOrderReq(s.customer.bearer, { items: s.items, fulfilment: "PICKUP" });
    expect(order.status).toBe(422);
    expect(await Order.countDocuments()).toBe(0);
  });

  it("still needs an address for delivery, and delivery is the default", async () => {
    await switchPickup(true);
    const s = await twoVendorScenario();
    expect((await quoteReq(s.customer.bearer, { items: s.items })).status).toBe(422);
    const q = await quoteReq(s.customer.bearer, { items: s.items, addressId: String(s.customer.address._id) });
    expect(q.status).toBe(200);
    expect(q.body.data.fulfilment).toBe("DELIVERY");
    expect(q.body.data.deliveryTotalKobo).toBeGreaterThan(0);
  });

  it("quotes pickup with no address and no delivery fee", async () => {
    await switchPickup(true);
    const s = await twoVendorScenario();
    const q = await quoteReq(s.customer.bearer, { items: s.items, fulfilment: "PICKUP" });
    expect(q.status).toBe(200);
    const d = q.body.data;
    expect(d.fulfilment).toBe("PICKUP");
    expect(d.address).toBeNull();
    expect(d.deliveryTotalKobo).toBe(0);
    expect(d.totalKobo).toBe(d.itemsSubtotalKobo);
    expect(d.legs.every((l: { delivery: { feeKobo: number } }) => l.delivery.feeKobo === 0)).toBe(true);
  });

  it("creates a pickup order: items only, no address, sub-orders marked pickup", async () => {
    await switchPickup(true);
    const s = await twoVendorScenario();
    const res = await placeOrderReq(s.customer.bearer, { items: s.items, fulfilment: "PICKUP" });
    expect(res.status).toBe(201);
    const order = (await Order.findById(res.body.data.orderId))!;
    expect(order.fulfilment).toBe("PICKUP");
    expect(order.deliveryTotalKobo).toBe(0);
    expect(order.totalKobo).toBe(order.itemsSubtotalKobo);
    expect(order.deliveryAddress?.line).toBeUndefined();
    const subs = await SubOrder.find({ orderId: order._id });
    expect(subs).toHaveLength(2);
    for (const sub of subs) {
      expect(sub.fulfilment).toBe("PICKUP");
      expect(sub.delivery!.feeKobo).toBe(0);
      expect(sub.delivery!.dropoff?.line).toBeUndefined();
    }
  });
});

describe("a paid pickup order", () => {
  async function paidPickup() {
    await switchPickup(true);
    const s = await twoVendorScenario();
    const res = await placeOrderReq(s.customer.bearer, { items: s.items, fulfilment: "PICKUP" });
    expect((await sendWebhook(chargeSuccess(res.body.data.reference))).status).toBe(200);
    const subs = await SubOrder.find({ orderId: res.body.data.orderId }).sort({ ref: 1 });
    const bodija = subs.find((x) => String(x.vendorId) === String(s.bodija.vendor._id))!;
    return { ...s, orderId: res.body.data.orderId as string, subs, bodija, vendorBearer: await loginToken(s.bodija.email) };
  }

  it("never goes to a handler, even with automatic assignment on", async () => {
    await Settings.updateOne({ key: "singleton" }, { autoAssignHandlers: true }, { upsert: true });
    await createHandler();
    const p = await paidPickup();
    expect(await autoAssignWaiting()).toBe(0);
    expect((await SubOrder.find({ orderId: p.orderId })).every((x) => !x.handlerId)).toBe(true);

    const admin = await createAdmin();
    const rider = await createHandler("rider2@example.com");
    const assign = await asUser(admin.bearer).post(`/admin/sub-orders/${p.bodija._id}/assign`, { handlerId: String(rider.user._id) });
    expect(assign.status).toBe(409);
    const waiting = await asUser(admin.bearer).get("/admin/deliveries?group=needs_handler");
    expect(waiting.body.data.deliveries).toHaveLength(0);
  });

  it("is collected by the customer: the vendor marks it ready, then collected, and the earnings hold starts", async () => {
    const p = await paidPickup();
    const vendor = asUser(p.vendorBearer);

    // Handing it over before it is packed is not allowed.
    expect((await vendor.post(`/vendor/orders/${p.bodija._id}/collected`)).status).toBe(409);

    expect((await vendor.post(`/vendor/orders/${p.bodija._id}/ready`)).status).toBe(200);
    const orderView = await asUser(p.customer.bearer).get(`/orders/${p.orderId}`);
    expect(orderView.body.data.fulfilment).toBe("PICKUP");
    expect(orderView.body.data.address).toBeNull();
    const mine = orderView.body.data.subOrders.find((x: { ref: string }) => x.ref === p.bodija.ref);
    expect(mine.pickupAddress).toBeTruthy();

    const done = await vendor.post(`/vendor/orders/${p.bodija._id}/collected`);
    expect(done.status).toBe(200);
    const after = (await SubOrder.findById(p.bodija._id))!;
    expect(after.status).toBe("DELIVERED");
    expect(after.deliveredAt).toBeInstanceOf(Date);
  });

  it("cannot be moved along by a rider", () => {
    expect(canTransition("READY_FOR_PICKUP", "PICKED_UP", "HANDLER", "PICKUP")).toBe(false);
    expect(canTransition("READY_FOR_PICKUP", "DELIVERED", "VENDOR", "PICKUP")).toBe(true);
    expect(allowedNext("READY_FOR_PICKUP", "HANDLER", "PICKUP")).toEqual([]);
  });
});

describe("a delivery order is unchanged", () => {
  it("cannot be marked collected by the vendor, and a vendor cannot skip the rider", async () => {
    await switchPickup(true);
    const s = await twoVendorScenario();
    const res = await placeOrderReq(s.customer.bearer, { items: s.items, addressId: String(s.customer.address._id) });
    expect(res.status).toBe(201);
    await sendWebhook(chargeSuccess(res.body.data.reference));
    const sub = (await SubOrder.findOne({ orderId: res.body.data.orderId, vendorId: s.bodija.vendor._id }))!;
    expect(sub.fulfilment).toBe("DELIVERY");
    const vendor = asUser(await loginToken(s.bodija.email));
    await vendor.post(`/vendor/orders/${sub._id}/ready`);
    expect((await vendor.post(`/vendor/orders/${sub._id}/collected`)).status).toBe(409);
    expect(canTransition("READY_FOR_PICKUP", "DELIVERED", "VENDOR", "DELIVERY")).toBe(false);
  });
});
