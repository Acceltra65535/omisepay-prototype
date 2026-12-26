'use client';

import { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import {
  CountryConfig,
  POPULAR_COUNTRIES,
  SORTED_ALL_COUNTRIES,
  getCountryByCode,
  formatPostalCode,
} from '../config/countries';
import {
  validateAvsAddress,
  normalizeAvsForToken,
} from '../utils/avs';
import {
  SUPPORTED_CURRENCIES,
  isCardBrandSupportedForCurrency,
  isSupportedCurrency,
  type SupportedCurrency,
} from '../config/omise';
import type { ExchangeRatesData } from '../utils/fx-rates';
import { classifyChargeOutcome } from '../utils/charge-status';

type PaymentStatus =
  | 'idle'
  | 'tokenizing'
  | 'charging'
  | 'awaiting_3ds'
  | 'verifying'
  | 'pending'
  | 'success'
  | 'failed';

interface ChargeResult {
  id: string;
  amount: number;
  currency: string;
  status: string;
  authorized: boolean;
  paid: boolean;
  authorize_uri: string | null;
  authenticated_by?: string | null;
  three_ds_verified?: boolean;
  payment_method?: string;
  reversed?: boolean;
  failure_code: string | null;
  failure_message: string | null;
  customer_id?: string | null;
  invoice_number?: string | null;
  invoice_description?: string | null;
  customer?: {
    email?: string | null;
    name?: string | null;
    phone?: string | null;
  } | null;
  payer?: {
    cardholder_name?: string | null;
    cardholder_email?: string | null;
    is_third_party_card?: boolean;
  } | null;
  card?: {
    last_digits: string;
    brand: string;
    name: string;
  };
  created_at?: string;
}

declare global {
  interface Window {
    Omise: {
      setPublicKey: (key: string) => void;
      createToken: (
        type: string,
        cardData: {
          name: string;
          number: string;
          expiration_month: number;
          expiration_year: number;
          security_code: string;
          street1?: string;
          street2?: string;
          city?: string;
          state?: string;
          postal_code?: string;
          country?: string;
          email?: string;
          phone_number?: string;
        },
        callback: (statusCode: number, response: any) => void,
      ) => void;
    };
    OmiseCard: any;
  }
}

// ── Helpers ──────────────────────────────────────────────────

function formatCardNumber(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 19);
  if (/^3[47]/.test(digits)) {
    return digits
      .replace(/^(\d{4})(\d{0,6})(\d{0,5})/, (_, p1, p2, p3) =>
        [p1, p2, p3].filter(Boolean).join(' '),
      )
      .trim();
  }
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ').trim();
}

function formatExpiry(value: string): string {
  const digits = value.replace(/\D/g, '').slice(0, 4);
  if (digits.length >= 3) {
    return digits.slice(0, 2) + '/' + digits.slice(2);
  }
  return digits;
}

function getCardBrand(number: string): string {
  const n = number.replace(/\D/g, '');
  if (/^4/.test(n)) return 'visa';
  if (/^5[1-5]/.test(n) || /^2[2-7]/.test(n)) return 'mastercard';
  if (/^3[47]/.test(n)) return 'amex';
  if (/^(6011|65|64[4-9])/.test(n)) return 'discover';
  if (/^35(2[89]|[3-8])/.test(n)) return 'jcb';
  return '';
}

/**
 * Standard Luhn mod-10 checksum validation for 13-19 digit PANs.
 */
export function isValidLuhn(cardNumber: string): boolean {
  const digits = cardNumber.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Restrict amount input to digits with at most a single decimal point and 2 fractional digits.
 */
export function sanitizeAmountInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (!cleaned) return '';
  const dotIdx = cleaned.indexOf('.');
  if (dotIdx === -1) {
    return cleaned.replace(/^0+(?=\d)/, '');
  }
  const intRaw = cleaned.slice(0, dotIdx);
  const intNormalized = intRaw === '' ? '0' : intRaw.replace(/^0+(?=\d)/, '');
  const fracRaw = cleaned.slice(dotIdx + 1).replace(/\./g, '').slice(0, 2);
  return `${intNormalized}.${fracRaw}`;
}

/**
 * Parse a decimal currency string (up to 2 decimal places) into exact integer subunits without float drift.
 */
export function parseAmountToSubunits(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
  const parts = trimmed.split('.');
  const intStr = parts[0] ?? '0';
  const fracStr = (parts[1] ?? '').padEnd(2, '0');
  const subunits = Number(intStr) * 100 + Number(fracStr);
  return Number.isSafeInteger(subunits) ? subunits : null;
}

// Card brands accepted by the Omise Singapore account (verified against Omise Vault:
// Visa / Mastercard / JCB are tokenized; Amex, Discover, Diners and UnionPay are rejected
// with "brand not supported"). Contact Omise support to enable more brands, then extend this list.
const ACCEPTED_CARD_BRANDS = ['visa', 'mastercard', 'jcb'] as const;
const ACCEPTED_BRANDS_LABEL = 'Visa, Mastercard, JCB';

// Turn Omise's raw "brand not supported (xxx)" error into an actionable message.
function friendlyBrandError(message: string, curr: SupportedCurrency): string {
  const allowedLabel = SUPPORTED_CURRENCIES[curr]?.supportedBrandsLabel || ACCEPTED_BRANDS_LABEL;
  if (/brand not supported/i.test(message)) {
    return `This card type is not supported for ${curr.toUpperCase()}. Please use a ${allowedLabel} card. (${message})`;
  }
  return message;
}

const CardBrandIcon = ({ brand }: { brand: string }) => {
  const icons: Record<string, string> = {
    visa: 'Visa',
    mastercard: 'Mastercard',
    amex: 'Amex',
    discover: 'Discover',
    jcb: 'JCB',
  };
  if (!brand) return null;
  return (
    <span className="absolute right-3 top-1/2 -translate-y-1/2 rounded bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-600">
      {icons[brand] || brand.toUpperCase()}
    </span>
  );
};

function formatDisplayAmount(raw: string): string {
  const parsed = parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return '0.00';
  return parsed.toFixed(2);
}

const UNSELECTED_COUNTRY_CONFIG: CountryConfig = {
  code: '',
  name: '',
  hasStates: false,
  stateLabel: 'State / Region',
  postalLabel: 'Postal code',
  postalPlaceholder: 'Postal / ZIP code',
  postalRequired: false,
  isAvsStrict: false,
};

const FIELD_ERROR_ELEMENT_IDS: Record<string, string> = {
  amount: 'amount',
  customerName: 'customer_name',
  customerEmail: 'customer_email',
  cardNumber: 'card',
  expiry: 'expiry',
  cvc: 'cvc',
  country: 'billing-address-country',
  street1: 'billing-address-street1',
  street2: 'billing-address-street2',
  city: 'billing-address-city',
  state: 'billing-address-state',
  postalCode: 'billing-address-postal',
};

function fieldErrorToElementId(key: string): string | null {
  return FIELD_ERROR_ELEMENT_IDS[key] ?? null;
}

// Dialing code helper for country
function getCountryDialCode(countryCode: string): string {
  const code = countryCode.toUpperCase();
  const dialCodes: Record<string, string> = {
    US: '+1',
    CA: '+1',
    SG: '+65',
    GB: '+44',
    AU: '+61',
    NZ: '+64',
    HK: '+852',
    CN: '+86',
    JP: '+81',
    TW: '+886',
    MY: '+60',
    TH: '+66',
    ID: '+62',
    PH: '+63',
    VN: '+84',
    KR: '+82',
    DE: '+49',
    FR: '+33',
    AE: '+971',
  };
  return dialCodes[code] || '+1';
}

export interface CurrencyReference {
  primary: string;
  text: string;
}

export function buildCurrencyReference(
  amountMajor: number,
  curr: SupportedCurrency,
  exchangeRates: ExchangeRatesData | null,
): CurrencyReference | null {
  if (!Number.isFinite(amountMajor) || amountMajor <= 0) return null;

  const cadPerSgd = exchangeRates?.rates.CAD || 1.035;
  const indicative = exchangeRates?.source === 'live' ? 'Indicative market rate' : 'Indicative rate';
  const reference = curr === 'sgd'
    ? `≈ CA$${(amountMajor * cadPerSgd).toFixed(2)} CAD`
    : `≈ S$${(amountMajor / cadPerSgd).toFixed(2)} SGD`;

  return {
    primary: reference,
    text: `${reference} · ${indicative}; Omise and issuer rates may differ`,
  };
}

export function getAuthenticationBadge(
  result: Pick<ChargeResult, 'authenticated_by' | 'payment_method'>,
): { label: string; tone: 'emerald' | 'amber' } {
  const authUpper = (result.authenticated_by || '').toUpperCase();
  if (authUpper === '3DS') {
    return { label: '✓ 3D Secure 2.0 (3DS)', tone: 'emerald' };
  }
  if (authUpper === 'PASSKEY') {
    return { label: '✓ Passkey (3DS2)', tone: 'emerald' };
  }
  if (result.authenticated_by) {
    return { label: `✓ ${result.authenticated_by}`, tone: 'emerald' };
  }
  if (result.payment_method === 'apple_pay') {
    return { label: '✓ Apple Pay (Device Authorization)', tone: 'emerald' };
  }
  return { label: 'Issuer authentication not reported', tone: 'amber' };
}

export const LAST_CHARGE_STORAGE_KEY = 'omise_last_charge_id';

function getStoredLastChargeId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(LAST_CHARGE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveStoredLastChargeId(chargeId: string): void {
  if (typeof window === 'undefined' || !chargeId) return;
  try {
    window.sessionStorage.setItem(LAST_CHARGE_STORAGE_KEY, chargeId);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function clearStoredLastChargeId(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(LAST_CHARGE_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

function getTerminalPaymentMessage(result: Pick<ChargeResult, 'status' | 'failure_code' | 'failure_message'>): string {
  if (result.failure_message) return result.failure_message;
  if (result.status === 'reversed') return 'Omise reports that this charge authorization was reversed.';
  if (result.status === 'expired') return 'This payment authorization expired before completion.';
  return result.failure_code
    ? `Payment was not completed (${result.failure_code}).`
    : 'The issuer or Omise did not approve this payment.';
}

function normalizeInternationalPhone(raw: string): string {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('00')) {
    return '+' + cleaned.slice(2);
  }
  return cleaned;
}

function randomInt(max: number): number {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    const val = arr[0];
    if (val !== undefined) {
      return val % max;
    }
  }
  return Math.floor(Math.random() * max);
}

/**
 * Generate an order/invoice number formatted as:
 * CBJ + Unix ms timestamp + 5 mixed-case alphanumeric characters (no hyphens).
 */
export function generateOrderNumber(): string {
  const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const LOWER = 'abcdefghijklmnopqrstuvwxyz';
  const DIGITS = '0123456789';
  const ALL = UPPER + LOWER + DIGITS;

  const chars: string[] = [
    UPPER.charAt(randomInt(UPPER.length)),
    LOWER.charAt(randomInt(LOWER.length)),
    DIGITS.charAt(randomInt(DIGITS.length)),
    ALL.charAt(randomInt(ALL.length)),
    ALL.charAt(randomInt(ALL.length)),
  ];

  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const a = chars[i];
    const b = chars[j];
    if (a !== undefined && b !== undefined) {
      chars[i] = b;
      chars[j] = a;
    }
  }

  return `CBJ${Date.now()}${chars.join('')}`;
}

type AddressField = 'country' | 'street1' | 'street2' | 'city' | 'state' | 'postalCode';

interface AddressValue {
  country: string;
  street1: string;
  street2: string;
  city: string;
  state: string;
  postalCode: string;
}

const EMPTY_ADDRESS: AddressValue = {
  country: '',
  street1: '',
  street2: '',
  city: '',
  state: '',
  postalCode: '',
};

interface CheckoutIdentity {
  name: string;
  email: string;
  phone: string;
  billingAddress: AddressValue;
}

const EMPTY_CHECKOUT_IDENTITY: CheckoutIdentity = {
  name: '',
  email: '',
  phone: '',
  billingAddress: EMPTY_ADDRESS,
};

function AddressFields({
  idPrefix,
  title,
  value,
  config,
  errors,
  disabled,
  autoCompleteSection,
  headerAction,
  onChange,
  onCountryChange,
}: {
  idPrefix: string;
  title: string;
  value: AddressValue;
  config: CountryConfig;
  errors: Record<string, string>;
  disabled: boolean;
  autoCompleteSection: 'shipping' | 'billing';
  headerAction?: React.ReactNode;
  onChange: (field: AddressField, value: string) => void;
  onCountryChange?: (countryCode: string) => void;
}) {
  const inputClass = (field: AddressField) =>
    `w-full rounded-xl border px-3.5 py-2.5 text-sm transition-all placeholder:text-slate-400 focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:opacity-60 ${
      errors[field]
        ? 'border-red-400 bg-red-50/20 text-red-900 focus:border-red-500 focus:ring-red-100'
        : 'border-slate-200 bg-white text-slate-800 focus:border-indigo-400 focus:ring-indigo-100'
    }`;

  const selectCountry = (newCountry: string) => {
    if (onCountryChange) {
      onCountryChange(newCountry);
      return;
    }
    onChange('country', newCountry);
    onChange('state', '');
    onChange('postalCode', '');
  };

  return (
    <div className="space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">{title}</span>
        {headerAction}
      </div>
      <div>
        <label htmlFor={`${idPrefix}-country`} className="mb-1.5 block text-sm font-medium text-slate-700">
          Country <span className="text-red-500">*</span>
        </label>
        <select
          id={`${idPrefix}-country`}
          value={value.country}
          onChange={(e) => selectCountry(e.target.value)}
          className={inputClass('country')}
          disabled={disabled}
          autoComplete={`${autoCompleteSection} country`}
        >
          <option value="">Select country…</option>
          <optgroup label="Popular Countries & Regions">
            {POPULAR_COUNTRIES.map((c) => (
              <option key={`${idPrefix}-pop-${c.code}`} value={c.code}>
                {c.name} ({c.code})
              </option>
            ))}
          </optgroup>
          <optgroup label="All Countries & Regions (A-Z)">
            {SORTED_ALL_COUNTRIES.map((c) => (
              <option key={`${idPrefix}-all-${c.code}`} value={c.code}>
                {c.name} ({c.code})
              </option>
            ))}
          </optgroup>
        </select>
        {errors.country && <p className="mt-1 text-xs text-red-500">{errors.country}</p>}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="sm:col-span-2">
          <label htmlFor={`${idPrefix}-street1`} className="mb-1.5 block text-sm font-medium text-slate-700">
            Street <span className="text-red-500">*</span>
          </label>
          <input
            id={`${idPrefix}-street1`}
            value={value.street1}
            onChange={(e) => onChange('street1', e.target.value)}
            className={inputClass('street1')}
            placeholder="123 Main St"
            autoComplete={`${autoCompleteSection} address-line1`}
            maxLength={50}
            disabled={disabled}
          />
          {errors.street1 && <p className="mt-1 text-xs text-red-500">{errors.street1}</p>}
        </div>
        <div>
          <label htmlFor={`${idPrefix}-street2`} className="mb-1.5 flex items-center justify-between text-sm font-medium text-slate-700">
            <span>Apt / suite</span>
            <span className="text-xs font-normal text-slate-400">Optional</span>
          </label>
          <input
            id={`${idPrefix}-street2`}
            value={value.street2}
            onChange={(e) => onChange('street2', e.target.value)}
            className={inputClass('street2')}
            placeholder="Apt, unit"
            autoComplete={`${autoCompleteSection} address-line2`}
            maxLength={50}
            disabled={disabled}
          />
          {errors.street2 && <p className="mt-1 text-xs text-red-500">{errors.street2}</p>}
        </div>
      </div>
      {config.hasStates ? (
        <>
          <div>
            <label htmlFor={`${idPrefix}-city`} className="mb-1.5 block text-sm font-medium text-slate-700">
              City <span className="text-red-500">*</span>
            </label>
            <input
              id={`${idPrefix}-city`}
              value={value.city}
              onChange={(e) => onChange('city', e.target.value)}
              className={inputClass('city')}
              placeholder="City"
              autoComplete={`${autoCompleteSection} address-level2`}
              maxLength={50}
              disabled={disabled}
            />
            {errors.city && <p className="mt-1 text-xs text-red-500">{errors.city}</p>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor={`${idPrefix}-state`} className="mb-1.5 block text-sm font-medium text-slate-700">
                {config.stateLabel} <span className="text-red-500">*</span>
              </label>
              {config.states?.length ? (
                <select
                  id={`${idPrefix}-state`}
                  value={value.state}
                  onChange={(e) => onChange('state', e.target.value)}
                  className={inputClass('state')}
                  disabled={disabled}
                  autoComplete={`${autoCompleteSection} address-level1`}
                >
                  <option value="">Select {config.stateLabel}…</option>
                  {config.states.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.code} – {item.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`${idPrefix}-state`}
                  value={value.state}
                  onChange={(e) => onChange('state', e.target.value)}
                  className={inputClass('state')}
                  placeholder={config.stateLabel}
                  autoComplete={`${autoCompleteSection} address-level1`}
                  maxLength={50}
                  disabled={disabled}
                />
              )}
              {errors.state && <p className="mt-1 text-xs text-red-500">{errors.state}</p>}
            </div>
            <div>
              <label htmlFor={`${idPrefix}-postal`} className="mb-1.5 flex items-center justify-between text-sm font-medium text-slate-700">
                <span>
                  {config.postalLabel} {config.postalRequired && <span className="text-red-500">*</span>}
                </span>
                {!config.postalRequired && (
                  <span className="text-xs font-normal text-slate-400">Optional</span>
                )}
              </label>
              <input
                id={`${idPrefix}-postal`}
                value={value.postalCode}
                onChange={(e) => onChange('postalCode', e.target.value)}
                onBlur={() =>
                  value.postalCode && onChange('postalCode', formatPostalCode(value.country, value.postalCode))
                }
                className={inputClass('postalCode')}
                placeholder={config.postalPlaceholder}
                autoComplete={`${autoCompleteSection} postal-code`}
                maxLength={16}
                disabled={disabled}
              />
              {errors.postalCode && <p className="mt-1 text-xs text-red-500">{errors.postalCode}</p>}
            </div>
          </div>
        </>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label htmlFor={`${idPrefix}-city`} className="mb-1.5 block text-sm font-medium text-slate-700">
              City <span className="text-red-500">*</span>
            </label>
            <input
              id={`${idPrefix}-city`}
              value={value.city}
              onChange={(e) => onChange('city', e.target.value)}
              className={inputClass('city')}
              placeholder="City"
              autoComplete={`${autoCompleteSection} address-level2`}
              maxLength={50}
              disabled={disabled}
            />
            {errors.city && <p className="mt-1 text-xs text-red-500">{errors.city}</p>}
          </div>
          <div>
            <label htmlFor={`${idPrefix}-postal`} className="mb-1.5 flex items-center justify-between text-sm font-medium text-slate-700">
              <span>
                {config.postalLabel} {config.postalRequired && <span className="text-red-500">*</span>}
              </span>
              {!config.postalRequired && (
                <span className="text-xs font-normal text-slate-400">Optional</span>
              )}
            </label>
            <input
              id={`${idPrefix}-postal`}
              value={value.postalCode}
              onChange={(e) => onChange('postalCode', e.target.value)}
              onBlur={() =>
                value.postalCode && onChange('postalCode', formatPostalCode(value.country, value.postalCode))
              }
              className={inputClass('postalCode')}
              placeholder={config.postalPlaceholder}
              autoComplete={`${autoCompleteSection} postal-code`}
              maxLength={16}
              disabled={disabled}
            />
            {errors.postalCode && <p className="mt-1 text-xs text-red-500">{errors.postalCode}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Payment Form Component ─────────────────────────────

export const PaymentForm = () => {
  // One identity supplies the invoice, card token, and billing address.
  const [invoiceNumber, setInvoiceNumber] = useState(() => generateOrderNumber());
  const [invoiceDescription, setInvoiceDescription] = useState('');
  const [identity, setIdentity] = useState<CheckoutIdentity>(() => ({
    ...EMPTY_CHECKOUT_IDENTITY,
    billingAddress: { ...EMPTY_ADDRESS },
  }));

  // Payment Currency & Amount (SGD default, plus CAD)
  const [currency, setCurrency] = useState<SupportedCurrency>('sgd');
  const currencyConfig = SUPPORTED_CURRENCIES[currency];
  const [amount, setAmount] = useState('');
  const [exchangeRates, setExchangeRates] = useState<ExchangeRatesData | null>(null);

  // Card data stays in Omise.js and never reaches the application server.
  const [cardNumber, setCardNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [cvc, setCvc] = useState('');

  // UI state & validation
  const [status, setStatus] = useState<PaymentStatus>('idle');
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [chargeResult, setChargeResult] = useState<ChargeResult | null>(null);
  const [omiseLoaded, setOmiseLoaded] = useState(false);
  const [isConfigured, setIsConfigured] = useState<boolean | null>(null);
  const [isLive, setIsLive] = useState(false);
  const [isApplePayAvailable, setIsApplePayAvailable] = useState(false);
  const scriptLoaded = useRef(false);
  const publicKeyRef = useRef('');
  const applePayMerchantIdRef = useRef('');
  const verifyRunIdRef = useRef(0);
  const verifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastVerifyEndpointRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined' && (window as any).ApplePaySession) {
      const isAvailable = (window as any).ApplePaySession.canMakePayments();
      setIsApplePayAvailable(isAvailable);
    }
    return () => {
      verifyRunIdRef.current += 1;
      if (verifyTimerRef.current) {
        clearTimeout(verifyTimerRef.current);
        verifyTimerRef.current = null;
      }
    };
  }, []);

  // Active country config (leave unselected when no country chosen yet)
  const countryConfig: CountryConfig = useMemo(
    () => (identity.billingAddress.country ? getCountryByCode(identity.billingAddress.country) : UNSELECTED_COUNTRY_CONFIG),
    [identity.billingAddress.country],
  );

  // Detected card brand
  const cardBrand = useMemo(() => getCardBrand(cardNumber), [cardNumber]);
  const maxCvcLength = cardBrand === 'amex' ? 4 : 3;

  // Dynamic cross-currency reference for form input (uses live FX rates from /api/config with safe fallback)
  const currencyReference = useMemo(
    () => buildCurrencyReference(parseFloat(amount || '0'), currency, exchangeRates),
    [amount, currency, exchangeRates],
  );

  // Separate receipt FX reference anchored to actual charged amount & currency (prevents post-3DS default-state mismatch)
  const receiptCurrencyReference = useMemo(() => {
    if (!chargeResult || typeof chargeResult.amount !== 'number') return null;
    const rawCurr = (chargeResult.currency || currency).toLowerCase();
    if (!isSupportedCurrency(rawCurr)) return null;
    const resCurr: SupportedCurrency = rawCurr;
    return buildCurrencyReference(chargeResult.amount / 100, resCurr, exchangeRates);
  }, [chargeResult, currency, exchangeRates]);

  // ── Load Configuration & Omise.js ─────────────────────────

  useEffect(() => {
    if (scriptLoaded.current) return;
    scriptLoaded.current = true;

    async function initOmise() {
      try {
        const res = await fetch('/api/config');
        const config = await res.json();
        setIsConfigured(config.isConfigured);
        setIsLive(config.isLive);
        if (config.applePayMerchantId) {
          applePayMerchantIdRef.current = config.applePayMerchantId;
        }
        if (config.exchangeRates) {
          setExchangeRates(config.exchangeRates);
        }

        if (typeof config.defaultCurrency === 'string' && isSupportedCurrency(config.defaultCurrency)) {
          setCurrency(config.defaultCurrency.toLowerCase());
        }

        if (!config.isConfigured) {
          return;
        }

        const setupOmise = () => {
          if (config.publicKey) {
            publicKeyRef.current = config.publicKey;
          }
          if (window.Omise && config.publicKey) {
            window.Omise.setPublicKey(config.publicKey);
            setOmiseLoaded(true);
          }
        };

        if (window.Omise) {
          setupOmise();
          return;
        }

        const script = document.createElement('script');
        script.src = 'https://cdn.omise.co/omise.js';
        script.async = true;
        script.onload = setupOmise;
        script.onerror = () => {
          setError('Failed to load Omise.js payment library. Please refresh the page.');
        };
        document.head.appendChild(script);
      } catch (err) {
        console.error('Failed to load Omise configuration', err);
        setIsConfigured(false);
      }
    }

    initOmise();
  }, []);

  // ── On Mount: Check if returning from 3DS verification ────

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const chargeId = params.get('charge_id');
    const ref = params.get('ref');
    const sessionChargeId = getStoredLastChargeId();

    if (chargeId && chargeId.startsWith('chrg_')) {
      setStatus('verifying');
      verifyCharge(`/api/charge/${chargeId}`);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (ref && ref.startsWith('om_ref_')) {
      setStatus('verifying');
      verifyCharge(`/api/charge/ref/${ref}`);
      window.history.replaceState({}, '', window.location.pathname);
    } else if (sessionChargeId?.startsWith('ref:')) {
      setStatus('verifying');
      verifyCharge(`/api/charge/ref/${sessionChargeId.slice(4)}`);
    } else if (sessionChargeId && sessionChargeId.startsWith('chrg_')) {
      setStatus('verifying');
      verifyCharge(`/api/charge/${sessionChargeId}`);
    }
  }, []);

  async function verifyCharge(endpoint: string, attempt = 1, runId?: number) {
    lastVerifyEndpointRef.current = endpoint;
    let activeRunId = runId;
    if (activeRunId === undefined) {
      verifyRunIdRef.current += 1;
      activeRunId = verifyRunIdRef.current;
      if (verifyTimerRef.current) {
        clearTimeout(verifyTimerRef.current);
        verifyTimerRef.current = null;
      }
    }

    if (activeRunId !== verifyRunIdRef.current) {
      return;
    }

    try {
      const response = await fetch(endpoint);
      const data = await response.json();

      if (activeRunId !== verifyRunIdRef.current) {
        return;
      }

      if (!response.ok) {
        throw new Error(data.error || 'Failed to verify charge status');
      }

      setChargeResult(data);
      const outcome = classifyChargeOutcome(data.status, data.paid, data.reversed);

      if (outcome === 'paid') {
        setError('');
        setStatus('success');
        clearStoredLastChargeId();
      } else if (outcome === 'terminal_failure') {
        setError(getTerminalPaymentMessage(data));
        setStatus('failed');
        clearStoredLastChargeId();
      } else if (attempt <= 5) {
        verifyTimerRef.current = setTimeout(
          () => verifyCharge(endpoint, attempt + 1, activeRunId),
          2000,
        );
      } else {
        const mismatch = data.status === 'successful' && data.paid !== true;
        setError(mismatch
          ? 'Omise has not confirmed that this charge is paid. Do not submit another payment.'
          : 'The latest charge status is not final. Do not submit another payment. Refresh the status later.');
        setStatus('pending');
      }
    } catch (err: any) {
      if (activeRunId !== verifyRunIdRef.current) {
        return;
      }
      if (attempt <= 3) {
        verifyTimerRef.current = setTimeout(
          () => verifyCharge(endpoint, attempt + 1, activeRunId),
          2000,
        );
      } else {
        setError('We could not confirm the latest charge status. The payment may still be processing. Do not submit another payment; refresh the status later.');
        setStatus('pending');
      }
    }
  }

  const handleIdentityFieldChange = (field: 'name' | 'email' | 'phone', value: string) => {
    setIdentity((current) => ({ ...current, [field]: value }));
    const errorKey = field === 'name' ? 'customerName' : field === 'email' ? 'customerEmail' : 'cardholderPhone';
    setFieldErrors((current) => {
      const next = { ...current };
      delete next[errorKey];
      return next;
    });
  };

  const handleBillingAddressChange = (field: AddressField, value: string) => {
    setIdentity((current) => ({
      ...current,
      billingAddress: {
        ...current.billingAddress,
        [field]: value,
        ...(field === 'country' ? { state: '', postalCode: '' } : {}),
      },
    }));
    setFieldErrors((current) => {
      const next = { ...current };
      delete next[field];
      if (field === 'country') {
        delete next.state;
        delete next.postalCode;
      }
      return next;
    });
  };

  // ── Comprehensive Form, Invoicing & AVS Validation ────────

  const validateForm = useCallback((): {
    valid: boolean;
    mainError?: string | undefined;
    errors: Record<string, string>;
  } => {
    const errors: Record<string, string> = {};

    // 1. Amount validation (1.00 to 20,000.00 in selected currency, max 2 decimal places)
    const amountSubunits = parseAmountToSubunits(amount);
    const symbol = currencyConfig.symbol;
    if (amountSubunits === null) {
      errors.amount = 'Enter a valid amount with up to 2 decimal places (e.g. 150.00)';
    } else if (amountSubunits < 100) {
      errors.amount = `Minimum amount is ${symbol}1.00`;
    } else if (amountSubunits > 2000000) {
      errors.amount = `Maximum amount is ${symbol}20,000.00`;
    }

    // 2. Customer Information & Address Validation (Step 1 order)
    if (!identity.name.trim()) {
      errors.customerName = 'Customer full name is required';
    } else if (identity.name.trim().length < 2) {
      errors.customerName = 'Customer name is too short';
    }

    if (!identity.email.trim()) {
      errors.customerEmail = 'Customer email is required for receipts';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity.email.trim())) {
      errors.customerEmail = 'Please enter a valid customer email address';
    }

    const customerAddressResult = validateAvsAddress(
      {
        country: identity.billingAddress.country,
        street1: identity.billingAddress.street1,
        street2: identity.billingAddress.street2,
        city: identity.billingAddress.city,
        state: identity.billingAddress.state,
        postalCode: identity.billingAddress.postalCode,
      },
      countryConfig,
    );
    if (!customerAddressResult.isValid) {
      for (const [field, message] of Object.entries(customerAddressResult.errors)) {
        errors[field] = message;
      }
    }

    if (!invoiceNumber.trim()) {
      errors.invoiceNumber = 'Invoice reference number is required';
    }

    // 3. Cardholder phone enriches the same customer identity sent to Omise.
    if (!identity.phone.trim()) {
      errors.cardholderPhone = 'Customer and cardholder phone is required';
    } else {
      const normalizedPhone = normalizeInternationalPhone(identity.phone);
      if (!/^\+[1-9]\d{6,14}$/.test(normalizedPhone)) {
        errors.cardholderPhone = `Use international format starting with + (e.g. ${getCountryDialCode(identity.billingAddress.country || 'SG')} 8123 4567)`;
      }
    }

    // 4. Card Number
    const rawCard = cardNumber.replace(/\D/g, '');
    if (!rawCard) {
      errors.cardNumber = 'Card number is required';
    } else if (rawCard.length < 13 || rawCard.length > 19) {
      errors.cardNumber = 'Invalid card number (13-19 digits required)';
    } else if (!isValidLuhn(rawCard)) {
      errors.cardNumber = 'Invalid card number — please check for typos';
    } else if (!(ACCEPTED_CARD_BRANDS as readonly string[]).includes(cardBrand)) {
      errors.cardNumber = `Unsupported card. Please use ${ACCEPTED_BRANDS_LABEL}.`;
    } else if (!isCardBrandSupportedForCurrency(cardBrand, currency)) {
      errors.cardNumber = `JCB is only supported for SGD. For ${currency.toUpperCase()}, use Visa or Mastercard.`;
    }

    // 5. Expiration Date (strict MM/YY check)
    if (!/^\d{2}\/\d{2}$/.test(expiry)) {
      errors.expiry = 'Enter expiry as MM/YY';
    } else {
      const [mmStr, yyStr] = expiry.split('/');
      const month = Number(mmStr);
      const year = Number(yyStr);
      if (Number.isNaN(month) || Number.isNaN(year) || month < 1 || month > 12) {
        errors.expiry = 'Invalid expiry month (01-12)';
      } else {
        const now = new Date();
        const currentYear = now.getFullYear() % 100;
        const currentMonth = now.getMonth() + 1;
        if (year < currentYear || (year === currentYear && month < currentMonth)) {
          errors.expiry = 'Card has expired';
        } else if (year > currentYear + 25) {
          errors.expiry = 'Invalid expiry year';
        }
      }
    }

    // 6. CVC / CVV
    const rawCvc = cvc.replace(/\D/g, '');
    const requiredCvcLen = cardBrand === 'amex' ? 4 : 3;
    if (!rawCvc) {
      errors.cvc = 'CVC code is required';
    } else if (rawCvc.length < requiredCvcLen) {
      errors.cvc = `${cardBrand === 'amex' ? '4' : '3'}-digit CVC required`;
    }

    const errorKeys = Object.keys(errors);
    const valid = errorKeys.length === 0;
    const mainError = valid ? undefined : errors[errorKeys[0]!];

    return { valid, mainError, errors };
  }, [amount, currencyConfig, identity, invoiceNumber, cardNumber, expiry, cvc, cardBrand, countryConfig, currency]);

  // ── Apple Pay Flow ─────────────────────────────────────────

  const handleApplePay = async () => {
    setError('');
    const amountInCents = parseAmountToSubunits(amount);
    if (amountInCents === null) {
      setError('Please enter a valid amount with up to 2 decimal places before using Apple Pay.');
      return;
    }
    if (amountInCents < 100) {
      setError(`Please enter a valid amount (Minimum ${currencyConfig.symbol}1.00) before using Apple Pay.`);
      return;
    }
    if (amountInCents > 2000000) {
      setError(`Amount exceeds maximum (${currencyConfig.symbol}20,000.00) for Apple Pay.`);
      return;
    }
    if (!identity.name.trim() || !identity.email.trim() || !identity.billingAddress.country || !identity.billingAddress.street1.trim() || !identity.billingAddress.city.trim()) {
      setError('Enter the same customer and cardholder name, email, and billing address before using Apple Pay.');
      return;
    }
    const applePayAddress = validateAvsAddress(identity.billingAddress, countryConfig);
    if (!applePayAddress.isValid) {
      setError(applePayAddress.firstError || 'Enter a valid billing address before using Apple Pay.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity.email.trim())) {
      setError('Please enter a valid customer email address before using Apple Pay.');
      return;
    }
      const normalizedApplePayPhone = normalizeInternationalPhone(identity.phone);
      if (!/^\+[1-9]\d{6,14}$/.test(normalizedApplePayPhone)) {
        setError(`Please enter a valid international cardholder phone number starting with + (e.g. ${getCountryDialCode(identity.billingAddress.country || 'SG')} 8123 4567).`);
        return;
      }

      const request = {
        countryCode: 'SG',
        currencyCode: currency.toUpperCase(),
        // Omise Multi-currency only accepts Visa / Mastercard, so JCB is offered for SGD only.
        supportedNetworks: [...currencyConfig.applePayNetworks],
        merchantCapabilities: ['supports3DS', 'supportsCredit', 'supportsDebit'],
        total: { label: 'Omise Pay', amount: (amountInCents / 100).toFixed(2) },
      };

      try {
        const session = new (window as any).ApplePaySession(3, request);

        session.onvalidatemerchant = async (event: any) => {
          try {
            const res = await fetch('/api/applepay/validate-merchant', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ validationUrl: event.validationURL }),
            });
            const merchantSession = await res.json();
            if (!res.ok) throw new Error(merchantSession.error || 'Merchant validation failed');
            session.completeMerchantValidation(merchantSession);
          } catch (err: any) {
            console.error('Apple Pay Merchant Validation Error:', err);
            session.abort();
            setError(err.message || 'Apple Pay Merchant Validation Failed. 请在 .env 中配置 APPLE_MERCHANT_ID、APPLE_MERCHANT_CERT_PATH、APPLE_MERCHANT_KEY_PATH。');
            setStatus('idle');
          }
        };

        session.onpaymentauthorized = async (event: any) => {
          let paymentRef: string | null = null;
          try {
            setStatus('tokenizing');

            // Tokenize Apple Pay with Omise Vault.
            // Omise requires tokenization[method], tokenization[data], tokenization[merchant_id]
            // (the Apple Pay Merchant ID registered with Omise, e.g. merchant.omise.sg.prod) and
            // tokenization[brand] (the network the customer picked in the sheet, e.g. "Visa").
            // Without brand, the resulting card has no brand and Omise rejects it as "brand not supported".
            const token = await new Promise<string>(async (resolve, reject) => {
              try {
                const pk = publicKeyRef.current;
                if (!pk) {
                  return reject(new Error('Omise Public Key not loaded for Apple Pay'));
                }
                const merchantId = applePayMerchantIdRef.current;
                if (!merchantId) {
                  return reject(
                    new Error('Apple Pay Merchant ID is not configured. 请在 .env 中设置 APPLE_MERCHANT_ID 并重启服务。'),
                  );
                }
                const paymentData = event.payment.token.paymentData;
                const formData = new URLSearchParams();
                formData.append('tokenization[method]', 'applepay');
                formData.append('tokenization[merchant_id]', merchantId);
                // Apple Pay reports "Visa" / "MasterCard" / "JCB", which match Omise's brand names.
                formData.append('tokenization[brand]', event.payment.token.paymentMethod?.network || '');
                formData.append('tokenization[billing_name]', identity.name.trim());
                formData.append('tokenization[billing_phone_number]', normalizedApplePayPhone);
                formData.append('tokenization[billing_country]', identity.billingAddress.country);
                formData.append('tokenization[billing_street1]', identity.billingAddress.street1.trim());
                formData.append('tokenization[billing_city]', identity.billingAddress.city.trim());
                if (identity.billingAddress.street2.trim()) formData.append('tokenization[billing_street2]', identity.billingAddress.street2.trim());
                if (identity.billingAddress.state.trim()) formData.append('tokenization[billing_state]', identity.billingAddress.state.trim());
                if (identity.billingAddress.postalCode.trim()) formData.append('tokenization[billing_postal_code]', identity.billingAddress.postalCode.trim());
                formData.append(
                  'tokenization[data]',
                  typeof paymentData === 'string' ? paymentData : JSON.stringify(paymentData),
                );
                const vaultRes = await fetch('https://vault.omise.co/tokens', {
                  method: 'POST',
                  headers: {
                    Authorization: 'Basic ' + btoa(pk + ':'),
                    'Content-Type': 'application/x-www-form-urlencoded',
                  },
                  body: formData.toString(),
                });
                const vaultData = await vaultRes.json();
                if (vaultRes.ok && vaultData.id) {
                  resolve(vaultData.id);
                } else {
                  reject(new Error(vaultData.message || 'Apple Pay tokenization failed'));
                }
              } catch (vaultErr: any) {
                reject(new Error(vaultErr.message || 'Apple Pay tokenization network error'));
              }
            });

            setStatus('charging');
            const clientRef = `om_ref_${window.crypto.randomUUID()}`;
            paymentRef = clientRef;
            saveStoredLastChargeId(`ref:${clientRef}`);
            const returnUri = window.location.origin + window.location.pathname + '?ref=' + clientRef;
            const applePayNetwork = String(event.payment.token.paymentMethod?.network || '').toLowerCase();

            const chargeResponse = await fetch('/api/charge', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                token,
                amount: amountInCents,
                currency: currency,
                return_uri: returnUri,
                client_ref: clientRef,
                is_apple_pay: true,
                card_brand: applePayNetwork || undefined,
                customer: {
                  name: identity.name.trim(),
                  email: identity.email.trim(),
                  phone: normalizedApplePayPhone,
                  address: {
                    country: identity.billingAddress.country,
                    street1: identity.billingAddress.street1.trim(),
                    street2: identity.billingAddress.street2.trim() || undefined,
                    city: identity.billingAddress.city.trim(),
                    state: identity.billingAddress.state.trim() || undefined,
                    postal_code: identity.billingAddress.postalCode.trim() || undefined,
                  },
                },
                invoice: {
                  invoice_number: invoiceNumber.trim() || undefined,
                  description: invoiceDescription.trim() || undefined,
                },
              }),
          });

          const chargeData = await chargeResponse.json();
          if (!chargeResponse.ok) {
            if (chargeResponse.status < 500) {
              clearStoredLastChargeId();
              paymentRef = null;
            }
            throw new Error((chargeData as any).error || 'Payment processing failed');
          }

          const outcome = classifyChargeOutcome(chargeData.status, chargeData.paid, chargeData.reversed);
          setChargeResult(chargeData);
          if (outcome === 'paid') {
            session.completePayment({ status: (window as any).ApplePaySession.STATUS_SUCCESS });
            clearStoredLastChargeId();
            setStatus('success');
          } else if (outcome === 'terminal_failure') {
            session.completePayment({ status: (window as any).ApplePaySession.STATUS_FAILURE });
            clearStoredLastChargeId();
            setStatus('failed');
            setError(getTerminalPaymentMessage(chargeData));
          } else if (chargeData.authorize_uri) {
            session.completePayment({ status: (window as any).ApplePaySession.STATUS_SUCCESS });
            saveStoredLastChargeId(chargeData.id || `ref:${clientRef}`);
            setStatus('awaiting_3ds');
            window.location.href = chargeData.authorize_uri;
          } else {
            session.completePayment({ status: (window as any).ApplePaySession.STATUS_FAILURE });
            saveStoredLastChargeId(chargeData.id || `ref:${clientRef}`);
            lastVerifyEndpointRef.current = chargeData.id
              ? `/api/charge/${chargeData.id}`
              : `/api/charge/ref/${clientRef}`;
            setError('Omise has not confirmed the final payment status. Do not submit another payment.');
            setStatus('verifying');
            verifyCharge(lastVerifyEndpointRef.current);
          }
        } catch (err: any) {
          console.error('Apple Pay Error:', err);
          session.completePayment({ status: (window as any).ApplePaySession.STATUS_FAILURE });
          if (paymentRef) {
            const endpoint = `/api/charge/ref/${paymentRef}`;
            lastVerifyEndpointRef.current = endpoint;
            setChargeResult(null);
            setError('We could not confirm the charge response. The payment may still be processing. Do not submit another payment.');
            setStatus('verifying');
            verifyCharge(endpoint);
          } else {
            clearStoredLastChargeId();
            setError(friendlyBrandError(err.message || 'Apple Pay transaction failed', currency));
            setStatus('idle');
          }
        }
      };

      session.oncancel = () => {
        clearStoredLastChargeId();
        setStatus('idle');
      };

      session.begin();
    } catch (err: any) {
      console.error('Failed to start Apple Pay:', err);
      setError('Apple Pay is not available on this device or browser.');
      setStatus('idle');
    }
  };

  // ── Submit Payment ─────────────────────────────────────────

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setError('');
      setFieldErrors({});

      if (!omiseLoaded) {
        setError('Payment security library is still initializing. Please wait a moment.');
        return;
      }

      const validation = validateForm();
      if (!validation.valid) {
        setFieldErrors(validation.errors);
        setError(validation.mainError || 'Please check the highlighted fields.');
        const firstKey = Object.keys(validation.errors)[0];
        const targetId = firstKey ? fieldErrorToElementId(firstKey) : null;
        if (targetId && typeof document !== 'undefined') {
          const el = document.getElementById(targetId);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.focus();
          }
        }
        return;
      }

      setStatus('tokenizing');

      const digits = cardNumber.replace(/\D/g, '');
      const expiryParts = expiry.split('/');
      const expirationMonth = parseInt(expiryParts[0]!, 10);
      const expirationYear = 2000 + parseInt(expiryParts[1]!, 10);
      let paymentRef: string | null = null;

      try {
        // Step 1: Normalize AVS address and create secure token with Omise.js
        const normalizedAddress = normalizeAvsForToken(identity.billingAddress,
          countryConfig,
        );

        const tokenCardholderEmail = identity.email.trim();
        const normalizedPhone = normalizeInternationalPhone(identity.phone);

        const tokenCardData: Record<string, string | number> = {
          name: identity.name.trim(),
          number: digits,
          expiration_month: expirationMonth,
          expiration_year: expirationYear,
          security_code: cvc.replace(/\D/g, ''),
          country: normalizedAddress.country,
          street1: normalizedAddress.street1,
          city: normalizedAddress.city,
        };

        if (tokenCardholderEmail) {
          tokenCardData.email = tokenCardholderEmail;
        }
        if (normalizedPhone) {
          tokenCardData.phone_number = normalizedPhone;
        }
        if (normalizedAddress.street2) {
          tokenCardData.street2 = normalizedAddress.street2;
        }
        if (normalizedAddress.state) {
          tokenCardData.state = normalizedAddress.state;
        }
        if (normalizedAddress.postal_code) {
          tokenCardData.postal_code = normalizedAddress.postal_code;
        }

        const token = await new Promise<string>((resolve, reject) => {
          window.Omise.createToken(
            'card',
            tokenCardData as any,
            (statusCode: number, response: any) => {
              if (statusCode === 200) {
                resolve(response.id);
              } else {
                reject(
                  new Error(
                    response.message ||
                    response.location ||
                    'Card tokenization failed. Please verify your card details.',
                  ),
                );
              }
            },
          );
        });

        // Step 2: Create the charge with one shared customer and cardholder identity.
        setStatus('charging');
        const amountInCents = parseAmountToSubunits(amount);
        if (amountInCents === null) {
          throw new Error('Enter a valid payment amount with up to 2 decimal places.');
        }

        const clientRef = `om_ref_${window.crypto.randomUUID()}`;
        paymentRef = clientRef;
        saveStoredLastChargeId(`ref:${clientRef}`);
        const returnUri =
          window.location.origin + window.location.pathname + '?ref=' + clientRef;

        const chargeResponse = await fetch('/api/charge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token,
            amount: amountInCents,
            currency: currency,
            return_uri: returnUri,
            client_ref: clientRef,
            card_brand: cardBrand || undefined,
            customer: {
              name: identity.name.trim(),
              email: identity.email.trim(),
              phone: normalizedPhone,
              address: {
                country: identity.billingAddress.country,
                street1: identity.billingAddress.street1.trim(),
                street2: identity.billingAddress.street2.trim() || undefined,
                city: identity.billingAddress.city.trim(),
                state: identity.billingAddress.state.trim() || undefined,
                postal_code: identity.billingAddress.postalCode.trim() || undefined,
              },
            },
            invoice: {
              invoice_number: invoiceNumber.trim(),
              description: invoiceDescription.trim() || undefined,
            },
          }),
        });

        const chargeData: ChargeResult = await chargeResponse.json();

        if (!chargeResponse.ok) {
          if (chargeResponse.status < 500) {
            clearStoredLastChargeId();
            paymentRef = null;
          }
          throw new Error(
            (chargeData as any).error || 'Payment processing failed',
          );
        }

        // A payment is successful only after Omise reports status=successful and paid=true.
        const outcome = classifyChargeOutcome(chargeData.status, chargeData.paid, chargeData.reversed);
        setChargeResult(chargeData);
        if (outcome === 'paid') {
          clearStoredLastChargeId();
          setStatus('success');
        } else if (outcome === 'terminal_failure') {
          clearStoredLastChargeId();
          paymentRef = null;
          setError(getTerminalPaymentMessage(chargeData));
          setStatus('failed');
        } else if (chargeData.authorize_uri) {
          saveStoredLastChargeId(chargeData.id || `ref:${clientRef}`);
          setStatus('awaiting_3ds');
          const redirectUri = chargeData.authorize_uri;
          setTimeout(() => {
            window.location.href = redirectUri;
          }, 800);
        } else {
          saveStoredLastChargeId(chargeData.id || `ref:${clientRef}`);
          const endpoint = chargeData.id
            ? `/api/charge/${chargeData.id}`
            : `/api/charge/ref/${clientRef}`;
          lastVerifyEndpointRef.current = endpoint;
          setStatus('verifying');
          verifyCharge(endpoint);
        }
      } catch (err: any) {
        if (paymentRef) {
          const endpoint = `/api/charge/ref/${paymentRef}`;
          lastVerifyEndpointRef.current = endpoint;
          setChargeResult(null);
          setError('We could not confirm the charge response. The payment may still be processing. Do not submit another payment.');
          setStatus('verifying');
          verifyCharge(endpoint);
        } else {
          setError(friendlyBrandError(err.message || 'An unexpected error occurred during payment.', currency));
          setStatus('idle');
        }
      }
    },
    [
      identity,
      cardNumber,
      cardBrand,
      expiry,
      cvc,
      amount,
      invoiceNumber,
      invoiceDescription,
      countryConfig,
      omiseLoaded,
      currency,
      validateForm,
    ],
  );

  const handleReset = () => {
    verifyRunIdRef.current += 1;
    if (verifyTimerRef.current) {
      clearTimeout(verifyTimerRef.current);
      verifyTimerRef.current = null;
    }
    lastVerifyEndpointRef.current = null;
    clearStoredLastChargeId();
    if (typeof window !== 'undefined' && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.has('ref') || params.has('charge_id')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
    }
    setInvoiceNumber(generateOrderNumber());
    setInvoiceDescription('');
    setIdentity({ ...EMPTY_CHECKOUT_IDENTITY, billingAddress: { ...EMPTY_ADDRESS } });
    setCardNumber('');
    setExpiry('');
    setCvc('');
    setAmount('');
    setStatus('idle');
    setError('');
    setFieldErrors({});
    setChargeResult(null);
  };

  const handleRefreshPendingStatus = () => {
    const endpoint =
      lastVerifyEndpointRef.current ||
      (chargeResult?.id ? `/api/charge/${chargeResult.id}` : null);
    if (!endpoint) return;
    setError('');
    setStatus('verifying');
    verifyCharge(endpoint);
  };

const isProcessing = status === 'tokenizing' || status === 'charging';

// Base styling for form inputs
const getInputClass = (fieldName: string) => {
  const hasError = Boolean(fieldErrors[fieldName]);
  return `w-full rounded-xl border ${hasError
    ? 'border-red-400 bg-red-50/20 text-red-900 focus:border-red-500 focus:ring-red-100'
    : 'border-slate-200 bg-slate-50/50 text-slate-800 focus:border-indigo-400 focus:bg-white focus:ring-indigo-100'
    } px-4 py-3 text-sm transition-all placeholder:text-slate-400 focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:opacity-60`;
};

// ── Render: Verifying (after 3DS callback) ─────────────────

if (status === 'verifying') {
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xl">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-indigo-50">
          <svg className="h-8 w-8 animate-spin text-indigo-600" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
        </div>
        <h3 className="mb-2 text-xl font-bold text-slate-800">Verifying Payment</h3>
        <p className="text-sm text-slate-500">Confirming authorization with your bank…</p>
      </div>
    </div>
  );
}

// ── Render: Awaiting 3DS Redirect ──────────────────────────

if (status === 'awaiting_3ds') {
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-blue-50 p-8 text-center shadow-xl">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-indigo-100">
          <svg className="h-8 w-8 animate-spin text-indigo-600" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
        </div>
        <h3 className="mb-2 text-xl font-bold text-indigo-800">3D Secure Verification</h3>
        <p className="text-sm text-indigo-600">Redirecting to your bank…</p>
        <p className="mt-2 text-xs text-slate-500">Do not close or refresh this window.</p>
      </div>
    </div>
  );
}

// ── Render: Pending Bank Confirmation (after polling timeout) ─

if (status === 'pending') {
  const pendingCurrRaw = (chargeResult?.currency || currency).toLowerCase();
  const pendingCurr: SupportedCurrency = isSupportedCurrency(pendingCurrRaw) ? pendingCurrRaw : 'sgd';
  const pendingCfg = SUPPORTED_CURRENCIES[pendingCurr];
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="rounded-2xl border border-amber-200 bg-gradient-to-br from-amber-50 via-white to-indigo-50/40 p-6 sm:p-8 text-center shadow-xl">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-amber-100 text-amber-700">
          <svg className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>
        <h3 className="mb-2 text-xl font-bold text-slate-900">Payment Pending — Do Not Pay Again</h3>
        <p className="mb-5 text-sm text-slate-600">
          Omise has not confirmed the final charge status yet. Do not submit another payment. Refresh the status below.
        </p>
        {chargeResult && (
          <div className="mb-6 space-y-2 rounded-xl border border-amber-200/80 bg-white/80 p-4 text-left text-xs sm:text-sm">
            <div className="flex justify-between py-1 border-b border-slate-100">
              <span className="text-slate-500">Invoice Reference</span>
              <span className="font-mono font-medium text-slate-800">
                {chargeResult.invoice_number || invoiceNumber}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100">
              <span className="text-slate-500">Transaction ID</span>
              <span className="font-mono text-xs text-slate-700">
                {chargeResult.id}
              </span>
            </div>
            <div className="flex justify-between py-1 border-b border-slate-100">
              <span className="text-slate-500">Amount</span>
              <span className="font-semibold text-slate-900">
                {pendingCfg.symbol}{(chargeResult.amount / 100).toFixed(2)} {pendingCfg.code.toUpperCase()}
              </span>
            </div>
            <div className="flex justify-between items-center py-1">
              <span className="text-slate-500">Status</span>
              <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                Pending Bank Confirmation
              </span>
            </div>
          </div>
        )}
        {error && <p className="mb-4 text-sm text-amber-800">{error}</p>}
        {!chargeResult && getStoredLastChargeId() && (
          <p className="mb-4 text-xs text-slate-500">Payment reference: <span className="font-mono">{getStoredLastChargeId()?.replace(/^ref:/, '')}</span></p>
        )}
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={handleRefreshPendingStatus}
            className="flex-1 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-md transition-all hover:bg-indigo-700 active:scale-[0.98]"
          >
            Refresh Status
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Render: Success (Receipt) ──────────────────────────────

if (status === 'success' && chargeResult) {
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="rounded-2xl border border-emerald-200 bg-white p-6 sm:p-8 text-left shadow-2xl">
        <div className="mb-6 flex items-start justify-between border-b border-slate-100 pb-5">
          <div>
            <div className="flex items-center gap-2">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
              </span>
              <h3 className="text-xl font-bold text-slate-800">Payment Receipt</h3>
            </div>
            <p className="mt-1 text-xs text-slate-500 font-mono">
              {chargeResult.invoice_number || invoiceNumber} · {(() => {
                const parsed = chargeResult.created_at ? new Date(chargeResult.created_at) : null;
                const displayDate = parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();
                return displayDate.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
              })()}
            </p>
          </div>
          <div className="rounded-lg border-2 border-emerald-600 bg-emerald-50 px-3 py-1 text-center font-bold uppercase tracking-wider text-emerald-700 text-sm">
            PAID
          </div>
        </div>

        {/* Amount Summary */}
        {(() => {
          const rawCurr = (chargeResult.currency || currency).toLowerCase();
          const resCurr = isSupportedCurrency(rawCurr) ? rawCurr : null;
          const resCfg = resCurr ? SUPPORTED_CURRENCIES[resCurr] : null;
          return (
            <div className="mb-6 rounded-xl bg-slate-50 p-4 border border-slate-100">
              <span className="text-xs uppercase font-semibold text-slate-400">Total Paid</span>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-3xl font-extrabold text-slate-900">
                  {resCfg
                    ? `${resCfg.symbol}${(chargeResult.amount / 100).toFixed(2)}`
                    : `${(chargeResult.amount / 100).toFixed(2)} ${rawCurr.toUpperCase()}`}
                </span>
                {resCfg && (
                  <span className="text-sm font-semibold text-slate-500">{resCfg.code.toUpperCase()}</span>
                )}
              </div>
              {receiptCurrencyReference && (
                <p className="mt-1 text-xs text-slate-500">
                  {receiptCurrencyReference.text}
                </p>
              )}
            </div>
          );
        })()}

        {/* Invoice & Customer Details Table */}
        <div className="mb-6 space-y-3 rounded-xl border border-slate-100 bg-slate-50/50 p-4 text-xs sm:text-sm">
          <div className="flex justify-between py-1 border-b border-slate-100">
            <span className="text-slate-500">Invoice Reference</span>
            <span className="font-mono font-medium text-slate-800">
              {chargeResult.invoice_number || invoiceNumber}
            </span>
          </div>
          {(chargeResult.invoice_description || invoiceDescription) && (
            <div className="flex justify-between py-1 border-b border-slate-100">
              <span className="text-slate-500">Description</span>
              <span className="text-slate-800 font-medium">
                {chargeResult.invoice_description || invoiceDescription}
              </span>
            </div>
          )}
          {chargeResult.customer_id && (
            <div className="flex justify-between py-1 border-b border-slate-100">
              <span className="text-slate-500">Customer ID</span>
              <span className="font-mono text-xs text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                {chargeResult.customer_id}
              </span>
            </div>
          )}
          <div className="flex justify-between py-1 border-b border-slate-100">
            <span className="text-slate-500">Customer / Cardholder</span>
            <span className="text-slate-800 font-medium">
              {chargeResult.customer?.name || identity.name || '—'}
            </span>
          </div>
          <div className="flex justify-between py-1 border-b border-slate-100">
            <span className="text-slate-500">Receipt Email</span>
            <span className="text-slate-800">
              {chargeResult.customer?.email || identity.email || '—'}
            </span>
          </div>
          <div className="flex justify-between py-1 border-b border-slate-100">
            <span className="text-slate-500">Transaction ID</span>
            <span className="font-mono text-xs text-slate-700">
              {chargeResult.id}
            </span>
          </div>
          <div className="flex justify-between py-1 border-b border-slate-100">
            <span className="text-slate-500">Authentication</span>
            {(() => {
              const badge = getAuthenticationBadge(chargeResult);
              return (
                <span
                  className={
                    badge.tone === 'emerald'
                      ? 'inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700'
                      : 'inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800'
                  }
                >
                  {badge.label}
                </span>
              );
            })()}
          </div>
          {chargeResult.card && (
            <div className="flex justify-between py-1">
              <span className="text-slate-500">Card</span>
              <span className="text-slate-800 font-medium">
                {chargeResult.card.brand.toUpperCase()} •••• {chargeResult.card.last_digits}
              </span>
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={() => window.print()}
            className="flex-1 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition-all hover:bg-slate-50 hover:shadow active:scale-[0.98] text-center"
          >
            Print Receipt
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="flex-1 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white transition-all hover:bg-indigo-700 hover:shadow-lg active:scale-[0.98] text-center"
          >
            Pay Another Invoice
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Render: Failed ─────────────────────────────────────────

if (status === 'failed') {
  return (
    <div className="mx-auto w-full max-w-xl">
      <div className="rounded-2xl border border-red-200 bg-gradient-to-br from-red-50 to-orange-50 p-8 text-center shadow-xl">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-100">
          <svg className="h-8 w-8 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </div>
        <h3 className="mb-2 text-2xl font-bold text-red-800">
          Payment Not Completed
        </h3>
        <p className="mb-4 text-sm text-red-600">{error}</p>
        {chargeResult && (
          <div className="mb-6 space-y-2 rounded-xl bg-white/70 p-4 text-left text-sm backdrop-blur-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">Transaction ID</span>
              <span className="font-mono text-xs text-slate-700">
                {chargeResult.id}
              </span>
            </div>
            {chargeResult.failure_code && (
              <div className="flex justify-between">
                <span className="text-slate-500">Decline Code</span>
                <span className="font-mono text-xs text-red-600">
                  {chargeResult.failure_code}
                </span>
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={handleReset}
          className="w-full rounded-xl bg-red-600 px-6 py-3 text-sm font-semibold text-white transition-all hover:bg-red-700 hover:shadow-lg active:scale-[0.98]"
        >
          Try Again
        </button>
      </div>
    </div>
  );
}

// ── Render: Interactive Payment Form ───────────────────────

const parsedSubunitsForButton = parseAmountToSubunits(amount);

return (
  <div className="mx-auto w-full max-w-xl">
    <div className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7 shadow-xl shadow-slate-200/50">
      {/* Configuration Notice */}
      {isConfigured === false && (
        <div className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-800">
          <p className="font-semibold">Omise keys not configured</p>
          <p className="mt-1 text-xs">
            Set <code className="rounded bg-amber-100 px-1 font-mono">.env</code> keys to enable live processing.
          </p>
        </div>
      )}

      {/* Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <span
            suppressHydrationWarning
            className="inline-block rounded-md bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-700 font-mono"
          >
            {invoiceNumber}
          </span>
          <h2 className="mt-1 text-xl font-bold text-slate-900">Payment</h2>
        </div>
        <div className="text-right">
          <span className="text-xs text-slate-400">Total</span>
          <div className="text-lg font-extrabold text-slate-900">
            {currencyConfig.symbol}{formatDisplayAmount(amount)}{' '}
            <span className="text-xs font-semibold text-slate-500">{currencyConfig.code.toUpperCase()}</span>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {/* Step 1: Customer & Amount */}
        <div aria-labelledby="customer-order-heading" className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-[11px] font-bold text-white">
                1
              </span>
              <h3 id="customer-order-heading" className="text-sm font-bold text-slate-800">
                Customer
              </h3>
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Currency">
              {(['sgd', 'cad'] as const).map((curr) => {
                const cfg = SUPPORTED_CURRENCIES[curr];
                const isSelected = currency === curr;
                return (
                  <button
                    key={curr}
                    type="button"
                    onClick={() => {
                      setCurrency(curr);
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.amount;
                        delete next.cardNumber;
                        return next;
                      });
                    }}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all ${
                      isSelected
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cfg.flag} {cfg.code.toUpperCase()}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Amount */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label htmlFor="amount" className="block text-sm font-medium text-slate-700">
                Amount ({currencyConfig.code.toUpperCase()}) <span className="text-red-500">*</span>
              </label>
              {currencyReference && (
                <span className="text-xs text-slate-500">
                  {currencyReference.primary} (indicative)
                </span>
              )}
            </div>
            <div className="relative">
              <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-500">
                {currencyConfig.symbol}
              </span>
              <input
                id="amount"
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  setAmount(sanitizeAmountInput(e.target.value));
                  if (fieldErrors.amount) {
                    setFieldErrors((prev) => {
                      const next = { ...prev };
                      delete next.amount;
                      return next;
                    });
                  }
                }}
                className={getInputClass('amount') + (currencyConfig.symbol.length > 2 ? ' pl-14' : ' pl-11') + ' font-medium text-base bg-white'}
                placeholder="0.00"
                disabled={isProcessing}
              />
            </div>
            {fieldErrors.amount && (
              <p className="mt-1 text-xs text-red-500">{fieldErrors.amount}</p>
            )}
          </div>

          {/* Shared customer and cardholder identity */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label htmlFor="customer_name" className="mb-1.5 block text-sm font-medium text-slate-700">
                Customer and cardholder name <span className="text-red-500">*</span>
              </label>
              <input
                id="customer_name"
                type="text"
                value={identity.name}
                onChange={(e) => handleIdentityFieldChange('name', e.target.value)}
                className={getInputClass('customerName') + ' bg-white'}
                placeholder="Alex Chen"
                autoComplete="cc-name"
                maxLength={70}
                disabled={isProcessing}
              />
              {fieldErrors.customerName && <p className="mt-1 text-xs text-red-500">{fieldErrors.customerName}</p>}
            </div>
            <div>
              <label htmlFor="customer_email" className="mb-1.5 block text-sm font-medium text-slate-700">
                Receipt and cardholder email <span className="text-red-500">*</span>
              </label>
              <input
                id="customer_email"
                type="email"
                value={identity.email}
                onChange={(e) => handleIdentityFieldChange('email', e.target.value)}
                className={getInputClass('customerEmail') + ' bg-white'}
                placeholder="alex@company.com"
                autoComplete="email"
                disabled={isProcessing}
              />
              {fieldErrors.customerEmail && <p className="mt-1 text-xs text-red-500">{fieldErrors.customerEmail}</p>}
            </div>
            <div>
              <label htmlFor="identity_phone" className="mb-1.5 block text-sm font-medium text-slate-700">
                Customer and cardholder phone <span className="text-red-500">*</span>
              </label>
              <input
                id="identity_phone"
                type="tel"
                value={identity.phone}
                onChange={(e) => handleIdentityFieldChange('phone', e.target.value)}
                className={getInputClass('cardholderPhone') + ' bg-white'}
                placeholder={`${getCountryDialCode(identity.billingAddress.country || 'SG')} 8123 4567`}
                autoComplete="tel"
                maxLength={24}
                disabled={isProcessing}
              />
              {fieldErrors.cardholderPhone && <p className="mt-1 text-xs text-red-500">{fieldErrors.cardholderPhone}</p>}
            </div>
          </div>

          <div className="border-t border-slate-200/80 pt-3.5">
            <AddressFields
              idPrefix="billing-address"
              title="Customer and cardholder billing address"
              value={identity.billingAddress}
              config={countryConfig}
              errors={fieldErrors}
              disabled={isProcessing}
              autoCompleteSection="billing"
              onChange={handleBillingAddressChange}
            />
          </div>

          {/* Optional Memo */}
          <div>
            <label htmlFor="invoice_desc" className="mb-1.5 flex items-center justify-between text-sm font-medium text-slate-700">
              <span>Memo</span>
              <span className="text-xs font-normal text-slate-400">Optional</span>
            </label>
            <input
              id="invoice_desc"
              type="text"
              value={invoiceDescription}
              onChange={(e) => setInvoiceDescription(e.target.value)}
              className={getInputClass('invoiceDescription') + ' bg-white'}
              placeholder="Order or service note"
              maxLength={60}
              disabled={isProcessing}
            />
          </div>
        </div>

        {/* Step 2: Payment & Cardholder */}
        <div aria-labelledby="payment-cardholder-heading" className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[11px] font-bold text-white">
              2
            </span>
            <h3 id="payment-cardholder-heading" className="text-sm font-bold text-slate-800">
              Payment
            </h3>
          </div>

          {isApplePayAvailable && (
            <div>
              <button
                type="button"
                onClick={handleApplePay}
                disabled={isProcessing}
                className="w-full flex items-center justify-center gap-2 rounded-xl bg-black px-4 py-3.5 font-bold text-white shadow-md transition-all hover:bg-slate-900 focus:outline-none focus:ring-4 focus:ring-slate-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <svg viewBox="0 0 40 16" width="40" height="16" fill="currentColor">
                  <path d="M14.93,7.21c0-1.63,1.33-2.61,2.58-3.23c-0.8-1.17-2.06-1.57-2.91-1.6c-1.24-0.12-2.43,0.73-3.06,0.73c-0.64,0-1.62-0.71-2.65-0.69C7.45,2.44,6.13,3.25,5.34,4.61c-1.6,2.78-0.41,6.89,1.15,9.15c0.76,1.11,1.67,2.33,2.87,2.29c1.17-0.04,1.61-0.75,3.02-0.75c1.4,0,1.81,0.75,3.04,0.73c1.24-0.02,2.02-1.11,2.78-2.22c0.88-1.29,1.24-2.54,1.26-2.61C19.41,11.18,14.93,9.45,14.93,7.21 M11.83,1.6C12.48,0.81,12.91,0,12.8-1.02C11.9,1.06,10.66,1.52,9.97,2.32c-0.6,0.7-1.12,1.59-0.97,2.58C10.02,4.98,11.23,4.41,11.83,1.6 M27.86,4.67v8.9h2.3v-8.9H27.86 M24.3,9.12c0-2.31-1.87-4.18-4.18-4.18c-2.31,0-4.18,1.87-4.18,4.18c0,2.31,1.87,4.18,4.18,4.18C22.43,13.3,24.3,11.43,24.3,9.12 M22.25,9.12c0,1.18-0.95,2.13-2.13,2.13c-1.18,0-2.13-0.95-2.13-2.13c0-1.18,0.95-2.13,2.13-2.13C21.3,6.99,22.25,7.94,22.25,9.12 M39.06,8.74c0-0.79-0.64-1.43-1.43-1.43h-2.92v4.86c0,0.79,0.64,1.43,1.43,1.43c0.79,0,1.43-0.64,1.43-1.43V8.74z M36.14,9.37V6.01h1.49v3.36H36.14z M32.65,11.05V2.32h2.05v8.73H32.65" />
                </svg>
                Pay with Apple Pay
              </button>
              <div className="relative mt-4">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-slate-200"></div>
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-white px-2.5 text-slate-400">or pay by card</span>
                </div>
              </div>
            </div>
          )}

          {/* Card Group */}
          <div className="border-t border-slate-100 pt-4 space-y-3.5">
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="card" className="block text-sm font-medium text-slate-700">
                  Card number <span className="text-red-500">*</span>
                </label>
                <span className="text-xs text-slate-400">{currencyConfig.supportedBrandsLabel}</span>
              </div>
              <div className="relative">
                <input
                  id="card"
                  type="text"
                  inputMode="numeric"
                  value={cardNumber}
                  onChange={(e) => {
                    setCardNumber(formatCardNumber(e.target.value));
                    if (fieldErrors.cardNumber) {
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.cardNumber;
                        return next;
                      });
                    }
                  }}
                  className={getInputClass('cardNumber') + ' tracking-wider pr-24'}
                  placeholder="•••• •••• •••• ••••"
                  autoComplete="cc-number"
                  maxLength={23}
                  disabled={isProcessing}
                />
                <CardBrandIcon brand={cardBrand} />
              </div>
              {fieldErrors.cardNumber && (
                <p className="mt-1 text-xs text-red-500">{fieldErrors.cardNumber}</p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="expiry" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Expiry <span className="text-red-500">*</span>
                </label>
                <input
                  id="expiry"
                  type="text"
                  inputMode="numeric"
                  value={expiry}
                  onChange={(e) => {
                    setExpiry(formatExpiry(e.target.value));
                    if (fieldErrors.expiry) {
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.expiry;
                        return next;
                      });
                    }
                  }}
                  className={getInputClass('expiry')}
                  placeholder="MM/YY"
                  autoComplete="cc-exp"
                  maxLength={5}
                  disabled={isProcessing}
                />
                {fieldErrors.expiry && (
                  <p className="mt-1 text-xs text-red-500">{fieldErrors.expiry}</p>
                )}
              </div>

              <div>
                <label htmlFor="cvc" className="mb-1.5 block text-sm font-medium text-slate-700">
                  CVC <span className="text-red-500">*</span>
                </label>
                <input
                  id="cvc"
                  type="password"
                  inputMode="numeric"
                  value={cvc}
                  onChange={(e) => {
                    setCvc(e.target.value.replace(/\D/g, '').slice(0, maxCvcLength));
                    if (fieldErrors.cvc) {
                      setFieldErrors((prev) => {
                        const next = { ...prev };
                        delete next.cvc;
                        return next;
                      });
                    }
                  }}
                  className={getInputClass('cvc')}
                  placeholder={cardBrand === 'amex' ? '••••' : '•••'}
                  autoComplete="cc-csc"
                  maxLength={maxCvcLength}
                  disabled={isProcessing}
                />
                {fieldErrors.cvc && (
                  <p className="mt-1 text-xs text-red-500">{fieldErrors.cvc}</p>
                )}
              </div>
            </div>
          </div>

        </div>

        {/* Top Error Message Banner */}
        {error && (
          <div className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-700">
            <svg className="mt-0.5 h-4 w-4 shrink-0 text-red-500" fill="currentColor" viewBox="0 0 20 20">
              <path
                fillRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                clipRule="evenodd"
              />
            </svg>
            <span className="font-medium">{error}</span>
          </div>
        )}

        {/* Submit Button */}
        <button
          type="submit"
          disabled={isProcessing || !omiseLoaded}
          className="relative w-full overflow-hidden rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 px-6 py-3.5 text-sm font-semibold text-white shadow-lg shadow-indigo-200 transition-all hover:from-indigo-700 hover:to-purple-700 hover:shadow-xl active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isProcessing ? (
            <span className="flex items-center justify-center gap-2">
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24">
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                  fill="none"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              {status === 'tokenizing' ? 'Securing card…' : 'Authorizing…'}
            </span>
          ) : parsedSubunitsForButton !== null && parsedSubunitsForButton > 0 ? (
            `Pay ${currencyConfig.symbol}${formatDisplayAmount(amount)} ${currencyConfig.code.toUpperCase()}`
          ) : (
            'Pay now'
          )}
        </button>

        <p className="text-center text-xs text-slate-400">3D Secure protected</p>
      </form>
    </div>
  </div>
);
};
