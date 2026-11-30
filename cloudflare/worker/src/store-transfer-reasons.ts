export const STORE_REASON_OPTIONS = Object.freeze({
  increase: ["當日售出回補", "現場客戶預訂", "顧客詢問款式現場無展示或現貨", "希望配給", "商品已由它店調走"],
  decrease: ["目前庫存足夠", "銷售較慢，暫不補貨", "門市陳列／倉儲空間不足"]
});

export function storeReasonDirection(quantity: number, suggested: number, manual: boolean, savedQuantity: number | null): "increase" | "decrease" | "unchanged" {
  if (manual && savedQuantity !== null) return quantity < savedQuantity ? "decrease" : quantity > savedQuantity ? "increase" : "unchanged";
  return quantity < suggested ? "decrease" : quantity > suggested || manual ? "increase" : "unchanged";
}

export function validStoreReason(reason: string, quantity: number, suggested: number, manual: boolean, savedQuantity: number | null, savedReason: string): boolean {
  // Existing free text is grandfathered only for the exact persisted quantity/reason pair.
  if (savedQuantity !== null && quantity === savedQuantity && reason === savedReason) return true;
  if (!reason && quantity === suggested && !manual) return true;
  const direction = storeReasonDirection(quantity, suggested, manual, savedQuantity);
  const choices = direction === "unchanged" ? [...STORE_REASON_OPTIONS.increase, ...STORE_REASON_OPTIONS.decrease] : STORE_REASON_OPTIONS[direction];
  return choices.includes(reason);
}
