import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createElement } from 'react';
import { Document, Font, Page, renderToBuffer } from '@react-pdf/renderer';
import type { SupportedCurrency } from '../../config/omise';
import { pdfContainers } from './lib/pdfStyles';
import { PdfDetails } from './app/component/form/pdfDetails';
import type { InvoicePdfInput } from './types';

const TEMPLATE = {
  headerWebsite: 'api.gov.sg', headerPhone: '80000000', headerAddress: '1 Marina Bay',
  headerCity: 'Singapore', headerState: 'SG', headerZip: '55555', headerCountry: 'SG',
  billToName: 'User', billToAddress: 'SG', billToCity: 'SG', billToState: 'SG', billToZip: '00000', billToCountry: 'SG',
  pageNumber: '2', issueDate: '2026-11-01T12:00:00', dueDate: '2026-11-08T12:00:00', customerNumber: '2802K',
  account: { currentWalletBalance: '60.00', remainingAcceleratedTraffic: '100G', accountStatus: 'Active', currency: 'TWD' },
  taxId: 'N./A', bank: { bankName: 'Bank of America', accountNumber: '000222', accountName: 'Cyberjar', swiftCode: 'XXX', routingCode: 'XXX', ifscCode: '' },
} as const;

const currencyCountry: Record<SupportedCurrency, 'SG' | 'CA'> = { sgd: 'SG', cad: 'CA' };

Font.register({ family: 'Geist', fonts: [
  { src: path.resolve(process.cwd(), 'public/fonts/Geist-Regular.ttf'), fontWeight: 400 },
  { src: path.resolve(process.cwd(), 'public/fonts/Geist-Medium.ttf'), fontWeight: 500 },
  { src: path.resolve(process.cwd(), 'public/fonts/Geist-SemiBold.ttf'), fontWeight: 600 },
  { src: path.resolve(process.cwd(), 'public/fonts/Geist-Bold.ttf'), fontWeight: 700 },
] });
Font.register({ family: 'Ioskeley Mono', fonts: [
  { src: path.resolve(process.cwd(), 'public/fonts/IoskeleyMono-Medium.ttf'), fontWeight: 500 },
  { src: path.resolve(process.cwd(), 'public/fonts/IoskeleyMono-SemiBold.ttf'), fontWeight: 600 },
] });

export async function renderInvoicePdf(input: InvoicePdfInput): Promise<Buffer> {
  if (!Number.isSafeInteger(input.amountSubunits) || input.amountSubunits <= 0) {
    throw new Error('Invoice PDF amount must be a positive integer in subunits.');
  }
  const flagPath = path.resolve(process.cwd(), `public/flags/${currencyCountry[input.currency]}.svg`);
  const countryImageUrl = `data:image/svg+xml;base64,${(await readFile(flagPath)).toString('base64')}`;
  const itemAmount = input.amountSubunits / 100;
  const invoiceTerms = {
    ...TEMPLATE,
    orderNumber: input.invoiceNumber,
  };
  const companyDetails = {
    email: input.customer.email,
    companyName: input.customer.name || 'Customer',
    companyAddress: [input.customer.address.street1, input.customer.address.street2].filter(Boolean).join(', '),
    companyCity: input.customer.address.city,
    companyState: input.customer.address.state,
    companyCountry: input.customer.address.country,
    companyZip: input.customer.address.postalCode,
    companyTaxId: TEMPLATE.taxId,
  };
  const invoiceDetails = {
    items: [{ id: 'payment', itemDescription: input.invoiceNumber, qty: 1, amount: itemAmount }],
    currency: input.currency.toUpperCase(),
  };
  const paymentDetails = { ...TEMPLATE.bank, currency: input.currency.toUpperCase() };
  const pdf = createElement(Document, null, createElement(Page, { size: 'A4', style: pdfContainers.page }, createElement(PdfDetails, {
    companyDetails,
    accountDetails: TEMPLATE.account,
    invoiceDetails,
    paymentDetails,
    invoiceTerms,
    countryImageUrl,
    accountCurrency: TEMPLATE.account.currency,
  })));
  return renderToBuffer(pdf);
}
