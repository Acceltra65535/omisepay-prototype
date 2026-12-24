import nodemailer from 'nodemailer';
import type { SmtpConfig } from '../config/smtp';
import { renderInvoicePdf } from './invoice-pdf/render-invoice-pdf';
import type { SupportedCurrency } from '../config/omise';

export interface InvoiceEmail {
  to: string;
  customerName: string;
  invoiceNumber: string;
  description: string;
  amountSubunits: number;
  currency: string;
  chargeId: string;
  customerAddress: { street1: string; street2: string; city: string; state: string; postalCode: string; country: string };
  pdfCurrency: SupportedCurrency;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return character;
    }
  });
}

function formatAmount(amountSubunits: number, currency: string): string {
  const code = currency.toUpperCase();
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: code }).format(amountSubunits / 100);
  } catch {
    return `${code} ${(amountSubunits / 100).toFixed(2)}`;
  }
}

function renderInvoice(email: InvoiceEmail, formattedAmount: string) {
  const safe = {
    customerName: escapeHtml(email.customerName || 'Customer'),
    invoiceNumber: escapeHtml(email.invoiceNumber),
    description: escapeHtml(email.description || 'Payment'),
    formattedAmount: escapeHtml(formattedAmount),
    chargeId: escapeHtml(email.chargeId),
  };

  return {
    text: [
      `Hello ${email.customerName || 'Customer'},`,
      '',
      'Your payment was successful. Here is your invoice.',
      `Invoice: ${email.invoiceNumber}`,
      `Description: ${email.description || 'Payment'}`,
      `Amount paid: ${formattedAmount}`,
      `Payment reference: ${email.chargeId}`,
      '',
    ].join('\n'),
    html: `<!doctype html><html><body style="margin:0;background:#f8fafc;font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:600px;margin:32px auto;padding:32px;background:#fff;border:1px solid #e2e8f0;border-radius:12px"><h1 style="margin:0 0 16px;font-size:22px">Payment invoice</h1><p>Hello ${safe.customerName},</p><p>Your payment was successful. Here is your invoice.</p><table style="width:100%;border-collapse:collapse;margin:24px 0"><tr><td style="padding:10px 0;color:#64748b">Invoice</td><td style="padding:10px 0;text-align:right">${safe.invoiceNumber}</td></tr><tr><td style="padding:10px 0;color:#64748b">Description</td><td style="padding:10px 0;text-align:right">${safe.description}</td></tr><tr><td style="padding:10px 0;color:#64748b">Amount paid</td><td style="padding:10px 0;text-align:right;font-weight:bold">${safe.formattedAmount}</td></tr></table><p style="font-size:12px;color:#64748b">Payment reference: ${safe.chargeId}</p></div></body></html>`,
  };
}

export async function sendInvoiceEmail(config: Extract<SmtpConfig, { kind: 'configured' }>, email: InvoiceEmail): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  const formattedAmount = formatAmount(email.amountSubunits, email.currency);
  const content = renderInvoice(email, formattedAmount);
  const pdf = await renderInvoicePdf({
    invoiceNumber: email.invoiceNumber,
    customer: { name: email.customerName, email: email.to, address: email.customerAddress },
    amountSubunits: email.amountSubunits,
    currency: email.pdfCurrency,
  });
  const safeInvoiceNumber = email.invoiceNumber.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'invoice';

  await transporter.sendMail({
    from: { name: config.fromName, address: config.fromEmail },
    to: email.to,
    subject: `Payment invoice ${email.invoiceNumber}`,
    text: content.text,
    html: content.html,
    attachments: [{ filename: `invoice-${safeInvoiceNumber}.pdf`, content: pdf, contentType: 'application/pdf' }],
  });
}
