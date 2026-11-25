import test from 'node:test';
import assert from 'node:assert/strict';
import {filingWatchRequest,readFilings} from '../lib/oron/sec-filings.ts';
import {marketWatchRequest,readFxRate} from '../lib/oron/ecb-market.ts';
import {readPublisherFeed} from '../lib/oron/publisher-feed.ts';
const header='KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS';
const read=(asOf:string,now:string,attributes?:{key?:string,value?:string,status?:string})=>readFxRate('GBP',async()=>new Response(header+'\n'+[attributes?.key||'EXR.D.GBP.EUR.SP00.A','D','GBP','EUR','SP00','A',asOf,attributes?.value||'0.84',attributes?.status||'A'].join(','),{headers:{'content-type':'text/csv'}}),Date.parse(now));

test('reference observations validate pair, date, value and actual-observation status',async()=>{
  assert.equal(marketWatchRequest('EUR/GBP reference rate falls below 0.84 GBP'),'ecb:fx:GBP:below:0.84');
  assert.throws(()=>marketWatchRequest('EUR/USD below 1 GBP'),/quoted currency/);
  assert.throws(()=>marketWatchRequest('EUR/USD below 0'),/positive/);
  assert.throws(()=>marketWatchRequest('AAPL above $225'),/share-quote source/);
  for(const row of [{key:'EXR.D.USD.EUR.SP00.A'},{value:'-0.84'},{status:'E'}])
    await assert.rejects(read('2026-11-25','2026-11-25T18:00:00Z',row),/verified observation/);
  await assert.rejects(read('2026-11-26','2026-11-25T18:00:00Z'),/verified observation/);
  await assert.rejects(read('2026-11-22','2026-11-25T18:00:00Z'),/verified observation/);
});

test('publication calendar distinguishes holiday, pending and late seasonal releases',async()=>{
  assert.equal((await read('2026-04-02','2026-04-06T19:00:00Z')).stale,false);
  assert.match((await read('2026-04-02','2026-04-06T19:00:00Z')).state,/closed/);
  assert.match((await read('2026-04-02','2026-04-07T13:00:00Z')).state,/pending/);
  assert.equal((await read('2026-04-02','2026-04-07T14:31:00Z')).stale,true);
  assert.match((await read('2026-12-24','2026-12-25T17:00:00Z')).state,/closed/);
  assert.equal((await read('2026-11-24','2026-11-25T15:31:00Z')).stale,true);
});

test('SEC metadata requires a contact and verifies issuer, accession, timestamps and form',async()=>{
  const feed=filingWatchRequest('Apple SEC filings');assert.equal(feed,'sec:AAPL');
  const recent={form:['4','10-K/A'],acceptanceDateTime:['2026-11-22T17:00:00Z','2026-11-23T17:00:00Z'],accessionNumber:['0000320193-26-000001','0000320193-26-000002']};
  const data={cik:320193,tickers:['AAPL'],filings:{recent}};
  const now=Date.parse('2026-11-24T17:00:00Z');
  const contact='fixture@example.invalid';
  const fixture=async(input:RequestInfo|URL,init?:RequestInit)=>{
    assert.equal(String(input),'https://data.sec.gov/submissions/CIK0000320193.json');
    assert.equal(new Headers(init?.headers).get('user-agent'),'Oron filing reader '+contact);
    return Response.json(data);
  };
  await assert.rejects(readFilings(feed,undefined,async()=>{assert.fail('no contact must make zero requests');},now),/operator contact/);
  const first=(await readFilings(feed,contact,fixture,now)).items;
  assert.equal(first.length,1);
  assert.equal(first[0].url,'https://www.sec.gov/Archives/edgar/data/320193/000032019326000002/0000320193-26-000002-index.htm');
  assert.equal(first[0].publishedAt,'2026-11-23T17:00:00.000Z');
  data.tickers=['MSFT'];
  await assert.rejects(readFilings(feed,contact,fixture,now),/selected issuer/);
  data.tickers=['AAPL'];
  recent.acceptanceDateTime[1]='2026-12-23T17:00:00Z';
  await assert.rejects(readFilings(feed,contact,fixture,now),/unverifiable/);
});

test('ECB news keeps original release dates and official links',async()=>{
  assert.equal(marketWatchRequest('ECB market news'),'ecb:news');
  const link='https://www.ecb.europa.eu/press/release.en.html';
  const xml=(url:string)=>'<rss><channel><title>ECB</title><item><title>Policy decisions</title><link>'+url+'</link><pubDate>Wed, 25 Nov 2026 11:00:00 +0100</pubDate></item></channel></rss>';
  const at=(url:string)=> async()=>new Response(xml(url),{headers:{'content-type':'application/rss+xml'}});
  const item=(await readPublisherFeed('ecb:news',at(link))).items[0];
  assert.equal(item.url,link);assert.equal(item.publishedAt,'2026-11-25T10:00:00.000Z');
  assert.equal(item.publisher,'European Central Bank');
  await assert.rejects(readPublisherFeed('ecb:news',at('https://unrelated.example/release')),/unsafe article link/);
});
