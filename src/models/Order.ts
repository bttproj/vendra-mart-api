import { Schema, model, type InferSchemaType, type HydratedDocument } from "mongoose";
import { FULFILMENTS } from "../domain/orderStateMachine.js";

const isInt = { validator: Number.isInteger, message: "{PATH} must be a whole number" };
// Optional amounts (such as "no minimum delivery fee") are null, which must stay valid.
const isIntOrNull = { validator: (v: unknown) => v === null || v === undefined || Number.isInteger(v), message: "{PATH} must be a whole number or empty" };
const kobo = { type: Number, required: true, min: 0, validate: isInt };
// An address is only needed when the order is delivered.
function isDelivery(this: { fulfilment?: string }) {
  return this.fulfilment !== "PICKUP";
}

// The customer's single checkout and single Paystack payment. Fulfilment status lives on each SubOrder.
export const ORDER_PAYMENT_STATUSES = ["PENDING_PAYMENT", "PAID", "CANCELLED"] as const;

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true }, // VM-10001
    customerId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    customer: { name: String, email: String, phone: String },
    // DELIVERY (the default, and every order placed before pickup existed) or PICKUP (the customer collects from each store; no address, no delivery fee).
    fulfilment: { type: String, enum: FULFILMENTS, default: "DELIVERY" },
    // Where it goes, frozen at purchase time. Editing the address book later changes nothing here. Not present on a pickup order.
    deliveryAddress: {
      label: String,
      line: { type: String, required: isDelivery },
      landmark: String,
      lat: { type: Number, required: isDelivery },
      lng: { type: Number, required: isDelivery },
      cityId: { type: Schema.Types.ObjectId, ref: "City" },
      cityName: String,
    },
    itemsSubtotalKobo: kobo,
    deliveryTotalKobo: kobo,
    totalKobo: kobo,
    status: { type: String, enum: ORDER_PAYMENT_STATUSES, default: "PENDING_PAYMENT", index: true },
    // The admin settings that applied when this order was placed. Later changes never touch them.
    pricing: {
      pricePerKmKobo: { ...kobo },
      minDeliveryFeeKobo: { type: Number, min: 0, validate: isIntOrNull, default: null },
      commissionBps: { type: Number, required: true, min: 0, max: 10000, validate: isInt },
    },
    payment: {
      provider: { type: String, default: "paystack" },
      reference: { type: String, required: true, unique: true },
      amountKobo: { ...kobo },
      paystackId: String,
      channel: String,
      paidAt: Date,
    },
    expiresAt: { type: Date, required: true, index: true },
    // Raised when something needs a human, for example a payment that arrives after the order expired.
    needsAttention: { type: Boolean, default: false, index: true },
    attentionReason: String,
    // Set when an admin has dealt with it (for example refunded the customer in the Paystack dashboard).
    attentionResolvedAt: Date,
    attentionResolvedBy: { type: Schema.Types.ObjectId, ref: "User" },
    attentionNote: String,
  },
  { timestamps: true },
);

export type OrderAttrs = InferSchemaType<typeof orderSchema>;
export type OrderDoc = HydratedDocument<OrderAttrs>;
export const Order = model("Order", orderSchema);
