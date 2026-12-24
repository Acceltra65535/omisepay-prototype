import type { Item } from '../types';
export const parseNumber = (value?: number | string | null): number => {
  if (value === undefined || value === null) return 0;
  if (typeof value === "string" && value.trim() === "") return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const roundCurrency = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  const fixed = value.toFixed(6);
  const rounded = fixed.includes("e")
    ? Math.round((value + Number.EPSILON) * 100) / 100
    : Number(`${Math.round(Number(`${fixed}e+2`))}e-2`);
  return rounded === 0 ? 0 : rounded;
};

export const getEffectiveQty = (qty?: number | string | null): number => {
  const parsed = parseNumber(qty);
  return parsed > 0 ? parsed : 1;
};

export const getItemLineTotal = (item: Item): number =>
  roundCurrency(getEffectiveQty(item.qty) * Math.max(0, parseNumber(item.amount)));

export const calculateInvoiceTotals = (
  items: Item[] = [],
  discount?: string | null,
  taxRate?: string | null
) => {
  const safeItems = Array.isArray(items) ? items : [];
  const subtotal = roundCurrency(
    safeItems.reduce((total, item) => total + getItemLineTotal(item), 0)
  );
  const discountValue = Math.max(0, roundCurrency(parseNumber(discount)));
  const discountedSubtotal = Math.max(0, roundCurrency(subtotal - discountValue));
  const taxRateValue = Math.max(0, parseNumber(taxRate));
  const taxAmount = roundCurrency(discountedSubtotal * (taxRateValue / 100));
  const totalAmount = roundCurrency(discountedSubtotal + taxAmount);

  return {
    subtotal,
    discountValue,
    discountedSubtotal,
    taxRateValue,
    taxAmount,
    totalAmount,
  };
};

export const addCommasToNumber = (value: number): string => {
  const rounded = roundCurrency(value);
  const parts = rounded.toString().split(".");
  parts[0] = (parts[0] ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return parts.join(".");
};

export const formatWalletBalance = (
  rawValue?: string | null,
  currencySymbol?: string
): string | null => {
  if (!rawValue) return null;
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  const candidate = trimmed
    .replace(/,/g, "")
    .replace(/^\s*[A-Za-z]{3}\s+/, "")
    .replace(/\s+[A-Za-z]{3}\s*$/, "")
    .replace(/^([+-]?\s*)[$€£¥₹₩₪₫৳₽₴₸]\s*/, "$1")
    .replace(/\s*[$€£¥₹₩₪₫৳₽₴₸]$/, "")
    .replace(/^([+-])\s+/, "$1")
    .trim();

  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(candidate)) {
    return trimmed;
  }

  const parsed = Number(candidate);
  if (!Number.isFinite(parsed)) {
    return trimmed;
  }

  const rounded = roundCurrency(parsed);
  const [integerPart = '0', decimalPart = '00'] = Math.abs(rounded).toFixed(2).split(".");
  const formattedAbs = `${integerPart.replace(
    /\B(?=(\d{3})+(?!\d))/g,
    ","
  )}.${decimalPart}`;

  return `${rounded < 0 ? "-" : ""}${currencySymbol || ""}${formattedAbs}`;
};
