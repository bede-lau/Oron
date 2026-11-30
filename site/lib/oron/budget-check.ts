import type { AssistantReply } from './format';
import { addLocalDays, localDateTime } from './schedule-time';

const KEYS = ['income','essentials','flexible','savings'] as const;
type Line = typeof KEYS[number];
const CURRENCIES = { '£':'GBP', '$':'USD', '€':'EUR', GBP:'GBP', USD:'USD', EUR:'EUR' } as const;
const FORMAT = 'Choose weekly or monthly and give income, essentials, flexible spending and savings in one currency. Put each item on its own line and enter zero where it applies.';
const DAILY_REQUEST = /^(?:please\s+)?(?:(?:daily budget|budget check daily)\b\s*:?\s*|how much can i (?:spend|budget) (?:a|each|per) day (?:with|if i have)\b\s*)([\s\S]*)$/i;
const DAILY_FORMAT = 'Give the amount you have left and the last day to include. Try “How much can I spend each day with £35 through tomorrow?”';

const needsInput = (summary: string) => ({ reply: {summary,sections:[],sources:[],followUp:null},ready:false });

function minorUnits(value: string) {
  const [whole,part=''] = value.replace(/,/g,'').split('.');
  return whole.length > 8 ? null : Number(whole)*100+Number(part.padEnd(2,'0'));
}

function moneyFormatter(currency: 'GBP' | 'USD' | 'EUR') {
  const format = new Intl.NumberFormat('en-GB',{style:'currency',currency,currencyDisplay:currency==='USD'?'code':'symbol'});
  return (amount: number) => format.format(amount/100);
}

function dailyBudget(text: string, now: number, zone: string): { reply: AssistantReply; ready: boolean } {
  if (text.length > 100) return needsInput(DAILY_FORMAT);
  const match = /^(GBP|USD|EUR|[£$€])\s*((?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,2})?)\s+(?:left\s+)?(?:through|until)\s+(today|tomorrow|\d{4}-\d{2}-\d{2})[.!?]?$/i.exec(text.trim());
  if (!match) return needsInput(DAILY_FORMAT);
  const amount = minorUnits(match[2]);
  if (amount === null) return needsInput('Keep the amount below 100 million in your selected currency.');
  const today = localDateTime(now,zone).date;
  const day = match[3].toLowerCase();
  const end = day === 'today' ? today : day === 'tomorrow' ? addLocalDays(today,1) : day;
  const last = Date.parse(`${end}T00:00:00Z`);
  if (!Number.isFinite(last) || new Date(last).toISOString().slice(0,10) !== end || end < today) {
    return needsInput('Choose a valid last day to include, from today onward.');
  }
  const days = (last - Date.parse(`${today}T00:00:00Z`))/86_400_000+1;
  const perDay = Math.floor(amount/days);
  const currency = CURRENCIES[match[1].toUpperCase() as keyof typeof CURRENCIES];
  const money = moneyFormatter(currency);
  const items = [`${today} through ${end} · ${days} ${days===1?'day':'days'} (${zone})`, `Starting amount · ${money(amount)} ${currency==='USD'?'':'('+currency+')'}`.trim()];
  const unallocated = amount - perDay*days;
  if (unallocated) items.push(`Unallocated after rounding down · ${money(unallocated)}`);
  return { ready:true, reply:{summary:`${money(perDay)} per day`,sections:[{title:'Spending window',items}],sources:[],followUp:null} };
}

export function budgetCheck(message: string, now: number, zone: string): { reply: AssistantReply; ready: boolean } | null {
  const daily = DAILY_REQUEST.exec(message.trim());
  if (daily) return dailyBudget(daily[1],now,zone);
  if (!/^\s*(?:please\s+)?budget check\b/i.test(message)) return null;
  const request = /^\s*(?:please\s+)?budget check\s+(weekly|monthly)\s*[:\n]\s*([\s\S]+)$/i.exec(message);
  if (!request || request[2].length > 350) return needsInput(FORMAT);
  const items = request[2].trim().split(/[;\n]+|,\s+(?=(?:income|essentials|flexible|savings)\b)/i).map(item=>item.trim()).filter(Boolean);
  const stated = new Map<Line,number>();
  let currency: 'GBP'|'USD'|'EUR'|null = null;
  for (const item of items) {
    const match = /^(income|essentials|flexible(?: spending)?|savings)\s*:?\s*(GBP|USD|EUR|[£$€])\s*((?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,2})?)\.?$/i.exec(item);
    if (!match) return needsInput(FORMAT);
    const key = match[1].toLowerCase().replace(' spending','') as Line;
    if (stated.has(key)) return needsInput(`Please enter ${key} only once for the same period.`);
    const unit = CURRENCIES[match[2].toUpperCase() as keyof typeof CURRENCIES];
    if (currency && currency !== unit) return needsInput('Use one currency for all four figures so they can be added directly.');
    currency = unit;
    const amount = minorUnits(match[3]);
    if (amount === null) return needsInput('Keep each value below 100 million in your selected currency.');
    stated.set(key,amount);
  }
  const missing = KEYS.filter(key=>!stated.has(key));
  if (!currency) return needsInput(FORMAT);
  if (missing.length) {
    const income = stated.get('income');
    const allocated = [...stated].reduce((sum,[key,amount]) => key === 'income' ? sum : sum + amount, 0);
    const money = moneyFormatter(currency);
    const partial = income === undefined ? `${money(allocated)} allocated so far` : `${money(income - allocated)} before ${missing.join(' and ')}`;
    return needsInput(`${partial}. To finish your ${request[1].toLowerCase()} check, include ${missing.join(' and ')} with the figures you entered.`);
  }
  const available = stated.get('income')! - stated.get('essentials')! - stated.get('flexible')! - stated.get('savings')!;
  const period = request[1].toLowerCase();
  const money = moneyFormatter(currency);
  const result = available < 0 ? `${money(-available)} over your ${period} income` : `${money(available)} left in your ${period} plan`;
  return {
    ready:true,
    reply:{
      summary:result,
      sections:[
        {title:`Your ${period} figures in ${currency}`,items:KEYS.map(key=>`${key[0].toUpperCase()}${key.slice(1)} · ${money(stated.get(key)!) }`)},
        {title:'Source',items:[`Calculated on ${localDateTime(now,zone).date} using the figures you entered.`,'Include irregular costs that belong in this period when you revise the figures.']},
      ],
      sources:[],
      followUp:null,
    },
  };
}
