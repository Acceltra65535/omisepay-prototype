import type { SupportedCurrency } from '../../config/omise';
export interface Item { id?: string | undefined; itemDescription: string; amount?: number | string | undefined; qty?: number | string | undefined }
export interface CompanyDetails {
  email: string; companyName: string; companyAddress: string; companyCity: string;
  companyState: string; companyCountry: string; companyTaxId: string; companyZip: string;
}
export interface AccountDetails { currentWalletBalance: string; remainingAcceleratedTraffic: string; accountStatus: string }
export interface InvoiceItemDetails { note?: string; discount?: string; taxRate?: string; items: Item[]; currency: string }
export interface PaymentDetails { bankName: string; accountNumber: string; accountName: string; routingCode: string; swiftCode: string; ifscCode: string; currency: string }
export interface InvoiceTerms {
  orderNumber: string; customerNumber: string; pageNumber: string; issueDate: string; dueDate: string;
  headerWebsite: string; headerPhone: string; headerAddress: string; headerCity: string; headerState: string; headerZip: string; headerCountry: string;
  billToName: string; billToAddress: string; billToCity: string; billToState: string; billToZip: string; billToCountry: string;
}

export interface InvoicePdfInput { invoiceNumber: string; customer: { name: string; email: string; address: { street1: string; street2: string; city: string; state: string; postalCode: string; country: string } }; amountSubunits: number; currency: SupportedCurrency }
