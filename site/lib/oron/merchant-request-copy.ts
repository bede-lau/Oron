export const merchantRequestTemplates={
 refund:{
  label:'Refund',
  recipientHint:'Use the customer support address on your receipt or order confirmation.',
  subject:'Refund request',
  question:'Please confirm whether a refund can be issued, its amount, and the expected timing.',
  details:'Include what you bought, the date and reason for the refund.',
 },
 cancellation:{
  label:'Subscription cancellation',
  recipientHint:'Use the cancellation contact listed on your subscription or renewal notice.',
  subject:'Subscription cancellation request',
  question:'Please confirm the effective cancellation date and any remaining charges.',
  details:'Include the subscription name and when you want it to end.',
 },
 negotiation:{
  label:'Bill review',
  recipientHint:'Use the billing contact on your latest bill.',
  subject:'Bill review request',
  question:'Please send any available adjustment and its terms for my review.',
  details:'Include the charge you want reviewed and the outcome you are asking for.',
 },
 reschedule:{
  label:'Service rescheduling',
  recipientHint:'Use the service contact in your appointment confirmation.',
  subject:'Service rescheduling request',
  question:'Please confirm whether the requested change is available, along with any fees.',
  details:'Include the current booking and the dates or times that work instead.',
 },
} as const;

export type MerchantRequestKind=keyof typeof merchantRequestTemplates;
