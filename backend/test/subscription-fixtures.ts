/** Labelled billing emails, invented but modelled on real formats. Add every mistake you find here. */
import type { BillingEmail } from '../src/services/subscription-signals';

export interface SubscriptionFixture {
  name: string;
  /** track = a subscription; ignore = must never appear; ask = one payment that may or may not repeat */
  expect: 'track' | 'ignore' | 'ask';
  service?: string;
  amount?: number;
  currency?: string;
  cycle?: string;
  event?: string;
  email: BillingEmail;
}

const mail = (fromName: string, fromAddress: string, subject: string, body: string, isBulk = false): BillingEmail => ({
  fromName, fromAddress, subject, bodyText: body, snippet: body.slice(0, 160), receivedAt: '2026-06-10T09:00:00.000Z', labelIds: ['INBOX'], isBulk,
});

export const SUBSCRIPTION_FIXTURES: SubscriptionFixture[] = [
  { name: 'streaming receipt', expect: 'track', service: 'Netflix', amount: 15.49, currency: 'USD', cycle: 'monthly', event: 'charge',
    email: mail('Netflix', 'info@account.netflix.com', 'Your Netflix payment receipt', 'We charged $15.49 to your card for your Standard plan. Your membership renews monthly until you cancel. Next billing date: July 10, 2026.') },
  { name: 'stripe receipt for a saas', expect: 'track', service: 'Claude', amount: 20, currency: 'USD', cycle: 'monthly', event: 'charge',
    email: mail('Anthropic, PBC', 'invoice+statements@mail.anthropic.com', 'Your receipt from Anthropic, PBC', 'Receipt from Anthropic, PBC. $20.00 paid June 10, 2026. Claude Pro, Jun 10 to Jul 10, 2026, billed monthly. Total $20.00.') },
  { name: 'apple receipt', expect: 'track', service: 'iCloud+', amount: 3.9, currency: 'ILS', cycle: 'monthly', event: 'charge',
    email: mail('Apple', 'no_reply@email.apple.com', 'Your receipt from Apple', 'iCloud+ with 50 GB of storage (Monthly). Renews July 10, 2026. ₪3.90. Total ₪3.90.') },
  { name: 'hebrew subscription', expect: 'track', service: 'סלקום tv', amount: 99, currency: 'ILS', cycle: 'monthly', event: 'charge',
    email: mail('סלקום tv', 'billing@cellcom.co.il', 'חשבונית עבור המנוי שלך', 'שלום דנה, חויבת בסך 99 ש"ח עבור מנוי חודשי לסלקום tv. החיוב הבא יתבצע ב-10.7.2026.') },
  { name: 'yearly renewal notice', expect: 'track', service: 'NordVPN', amount: 99.48, currency: 'USD', cycle: 'yearly', event: 'renewal_notice',
    email: mail('NordVPN', 'support@nordvpn.com', 'Your subscription renews soon', 'Your NordVPN plan will renew automatically on June 24, 2026 for $99.48 per year. No action is needed.') },
  { name: 'cancellation', expect: 'track', service: 'Spotify', event: 'cancelled',
    email: mail('Spotify', 'no-reply@spotify.com', 'Your Premium subscription was cancelled', 'You cancelled Spotify Premium. Your subscription ends on June 20, 2026.') },
  { name: 'receipt that does not say it repeats', expect: 'ask', service: 'Pixelforge', amount: 12, currency: 'USD', event: 'charge',
    email: mail('Pixelforge', 'receipts@stripe.com', 'Your receipt from Pixelforge', 'Receipt from Pixelforge. Amount paid $12.00. Pixelforge Pro x 1. Questions? Contact us.') },

  { name: 'food order', expect: 'ignore', email: mail('Wolt', 'info@wolt.com', 'Your order confirmation', 'Thanks for ordering from Burger Bar. Total ₪84.00. Paid by card.') },
  { name: 'ride', expect: 'ignore', email: mail('Uber', 'noreply@uber.com', 'Your trip with Uber', 'Thanks for riding, Dana. Total $14.20.') },
  { name: 'online course', expect: 'ignore', email: mail('Udemy', 'no-reply@udemy.com', 'Receipt for your purchase', 'You bought Complete Node.js for $12.99. Lifetime access.') },
  { name: 'discount offer', expect: 'ignore', email: mail('Spotify', 'no-reply@spotify.com', 'Save 50% on 3 months of Premium', 'Get 3 months for the price of one. $11.99 per month after. Cancel anytime.', true) },
  { name: 'upgrade pitch', expect: 'ignore', email: mail('Notion', 'team@mail.notion.so', 'Your plan could do more', 'Upgrade your subscription to Plus for $10 per month and get unlimited uploads.', true) },
  { name: 'card statement', expect: 'ignore', email: mail('Cal Card', 'service@cal-card.example', 'Your monthly statement', 'Your monthly card statement is ready. Total charges ₪4,312.50.') },
  { name: 'electricity bill', expect: 'ignore', email: mail('City Power', 'bills@citypower.example', 'Your electricity invoice', 'Invoice for May: ₪412.80. Payment is due June 30.') },
  { name: 'free account', expect: 'ignore', email: mail('Figma', 'no-reply@figma.com', 'Welcome to your Free plan', 'Your Figma account is ready. You are on the Free plan, $0 per month.') },
  { name: 'refund for a shop order', expect: 'ignore', email: mail('Shopline', 'help@shopline.example', 'Payment refunded', 'We refunded $35.00 for the shoes you returned.') },
];
