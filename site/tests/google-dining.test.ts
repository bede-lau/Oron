import test from 'node:test';
import assert from 'node:assert/strict';
import {diningIntentOf, publicVenueQuery, type DiningRequest} from '../lib/oron/dining.ts';
import {matchesGoogleDiningReceipt} from '../lib/oron/google-dining.ts';
import {GoogleClient} from '../lib/oron/providers.ts';

const request: DiningRequest = {
  intent:'reservation', venue:'Blue Heron', area:'Sheffield', date:'2026-11-30',
  time:'18:30', partySize:2, timeZone:'Europe/London', notes:'',
};
const subject = 'Your reservation at Blue Heron Sheffield is confirmed';
const snippet = 'Reservation confirmed View reservation 30 Nov Blue Heron Sheffield Upcoming reservation Reservation for 2 Mon · 18:30 (GMT) Call Calendar Modify Cancel';
const body = 'Your class is booked\nBlue Heron Sheffield\nReservation • 18:30 • 30 Nov 2026\nView Reservation';
const auth = 'mx.google.com; dkim=pass header.i=@google.com; dmarc=pass (p=REJECT) header.from=google.com';

test('recognizes an explicit Google table request while excluding flights and calendar-only messages', () => {
  assert.equal(diningIntentOf('Book Blue Heron for two at 6:30 pm on 30 November through Google'), 'reservation');
  assert.equal(diningIntentOf('Book flights for two through Google'), 'none');
  assert.equal(diningIntentOf('Already booked a table for two at Blue Heron, put it in Google Calendar'), 'calendar_only');
  assert.equal(publicVenueQuery({...request, notes:'Email guest@example.com with a phone number'}, {
    ownerText:'Book a table at Blue Heron in Sheffield on Google for two on 30 November',
  }, 'maps'), 'Blue Heron Sheffield restaurant');
});

test('Gmail receipt admission requires Google authentication and the exact branch, date, slot, zone and guest count', async () => {
  const fetcher: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/messages')) return Response.json({messages:[{id:'test-receipt'}]});
    return Response.json({
      id:'test-receipt', internalDate:String(Date.UTC(2026,10,26)), snippet,
      payload:{mimeType:'text/plain',body:{data:Buffer.from(body).toString('base64url')},headers:[
        {name:'From',value:'Reserve with Google <reserve-noreply@google.com>'},
        {name:'Authentication-Results',value:auth}, {name:'Subject',value:subject},
      ]},
    });
  };
  const client = new GoogleClient('fixture-token', {fetcher});
  const [receipt] = await client.listGmail('from:reserve-noreply@google.com', 8, {verifyGoogleSender:true});
  assert.equal(matchesGoogleDiningReceipt(receipt,request),true);
  for (const label of ['UTC', 'GMT+0', 'Greenwich Mean Time', 'GMT\u200e']) {
    assert.equal(matchesGoogleDiningReceipt({...receipt,content:receipt.content.replace('(GMT)', `(${label})`)},request),true,label);
  }
  for (const label of ['GMT+01:00', 'GMT−5', 'UTC+14:30']) {
    assert.equal(matchesGoogleDiningReceipt({...receipt,content:receipt.content.replace('(GMT)', `(${label})`)},request),false,label);
  }
  const summerLocal = {...request,date:'2026-06-29'};
  const summerReceipt = {...receipt,content:receipt.content.replace('30 Nov 2026','29 Jun 2026')};
  assert.equal(matchesGoogleDiningReceipt(summerReceipt,summerLocal),false,'British summer time does not match GMT');
  assert.equal(matchesGoogleDiningReceipt({...summerReceipt,content:summerReceipt.content.replace('(GMT)','(GMT+01:00)')},summerLocal),true);
  for (const edit of [
    {venue:'Red Heron'}, {area:'Leeds'}, {date:'2026-11-29'}, {date:'2027-11-30'},
    {time:'18:00'}, {partySize:3}, {timeZone:'America/New_York'},
  ]) assert.equal(matchesGoogleDiningReceipt(receipt,{...request,...edit}),false,JSON.stringify(edit));
  assert.equal(matchesGoogleDiningReceipt({...receipt,metadata:{...receipt.metadata,authenticatedGoogleSender:false}},request),false);
  assert.equal(matchesGoogleDiningReceipt({...receipt,title:'Your reservation at Blue Heron Sheffield was cancelled'},request),false);
  assert.equal(matchesGoogleDiningReceipt({...receipt,content:snippet},request),false,'the snippet lacks a full date');
  const [ordinary] = await client.listGmail('from:reserve-noreply@google.com', 8);
  assert.equal(ordinary.metadata.authenticatedGoogleSender,undefined);
});
