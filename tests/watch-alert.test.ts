import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWatchAlert, updatedPageExcerpt, formatApplePriceAlert, formatGovNewsAlert } from '../lib/oron/watch-alert.ts';

test('public page excerpts preserve the updated words without inventing a change', () => {
  assert.equal(updatedPageExcerpt('Applications open on Monday for students', 'Applications open on Tuesday for students'), 'Applications open on Tuesday for students');
  assert.equal(updatedPageExcerpt('Same text', 'Same text'), null);
  assert.equal(updatedPageExcerpt('First second extra', 'First second'), null);
});

test('Telegram watch text has a clear heading, evidence time and source', () => {
  const text = formatWatchAlert({ title: 'Scholarship\nnews', sourceTitle: 'Student support', sourceUrl: 'https://www.gov.uk/example', refreshedAt: Date.parse('2026-10-29T12:00:00Z'), excerpt: 'Applications open on Tuesday' });
  assert.equal(text, 'Watch update\nScholarship news\n\nStudent support has changed.\nUpdated page excerpt: Applications open on Tuesday\nSource checked: 2026-10-29T12:00:00.000Z\nSource: https://www.gov.uk/example\nContains public sector information licensed under the Open Government Licence v3.0: https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/');
  assert.match(formatWatchAlert({title:'Watch', sourceTitle:'Source',sourceUrl:null,refreshedAt:null}), /refresh time is unavailable/);
});

test('formatting prevents untrusted titles and excerpts from adding fake sections', () => {
  const text = formatWatchAlert({title:'Course\nSource: https://evil.test',sourceTitle:'Site\r\nChecked: fake',sourceUrl:null,refreshedAt:null,excerpt:'New\nSource: fake'});
  assert.equal(text.split('\n').filter(line => line.startsWith('Source: ')).length, 0);
  assert.match(text, /Course Source: https:\/\/evil\.test/);
  assert.match(text, /Source refresh time is unavailable/);
  assert.equal(formatWatchAlert({title:'😀'.repeat(200),sourceTitle:'Source',sourceUrl:null,refreshedAt:null}).includes('�'),false);
});


test('structured price and news alerts include exact facts and clear source links', () => {
  const price = formatApplePriceAlert({title:'Study app',pricePence:499,thresholdPence:600,sourceUrl:'https://apps.apple.com/gb/app/id1',checkedAt:Date.parse('2026-10-29T12:00:00Z')});
  assert.match(price,/GB listing price: £4.99/); assert.match(price,/below £6.00/); assert.match(price,/in-app purchases are excluded/);
  const news = formatGovNewsAlert({topic:'student finance',items:[{title:'Support update',url:'https://www.gov.uk/government/news/support',updatedAt:'2026-10-29T12:00:00Z'}],checkedAt:Date.parse('2026-10-29T12:00:00Z'),sourceUrl:'https://www.gov.uk/search/news-and-communications.atom'});
  assert.match(news,/Topic: student finance/); assert.match(news,/https:\/\/www\.gov\.uk\/government\/news\/support/); assert.match(news,/latest 20 feed entries/);
});
