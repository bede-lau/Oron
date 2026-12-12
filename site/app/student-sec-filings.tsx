'use client';

import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import type {StudentSecFilingsResult} from '@/lib/oron/student-sec-filings';
import {useStudentRead} from './student-read-request';

const issuers = {AAPL:'Apple (AAPL)', MSFT:'Microsoft (MSFT)'} as const;
type Issuer = keyof typeof issuers;
const filedDay = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium',timeZone:'UTC'});
const utc = new Intl.DateTimeFormat('en-GB', {dateStyle:'medium',timeStyle:'short',timeZone:'UTC'});

export default function StudentSecFilings(){
  const [issuer,setIssuer] = useState<Issuer|''>('');
  const [result,setResult] = useState<StudentSecFilingsResult|null>(null);
  const {busy:pending,error,setError,cancel,run,inFlight}=useStudentRead('/api/student-workspace/sec-filings','Unable to check filings. Try again.',{exclusive:true});
  const busy=!!pending;

  function chooseIssuer(value:Issuer|''){
    cancel();
    setIssuer(value);
    setResult(null);
    setError('');
  }

  async function check(){
    if(!issuer||inFlight())return;
    setResult(null);
    await run<StudentSecFilingsResult>('check',{issuer},reply=>{
      if(reply.issuer!==issuer)throw Error('The filing response did not match your selected company. Try again.');
      setResult(reply);
    });
  }

  return <Card render={<section/>} aria-labelledby="student-sec-title" className="settings-card space-y-3">
    <h2 id="student-sec-title" className="text-lg font-semibold">Company filings</h2>
    <p>See up to five recent SEC filings for a company. These include current reports (8-K), quarterly reports (10-Q), annual reports (10-K) and their amendments.</p>
    <form className="grid gap-3" onSubmit={e=>{e.preventDefault();void check();}}>
      <label>Company <select value={issuer} required onChange={e=>chooseIssuer(e.target.value as Issuer|'')}>
        <option value="">Choose a company</option>
        {Object.entries(issuers).map(([value,label])=><option value={value} key={value}>{label}</option>)}
      </select></label>
      <Button type="submit" disabled={!issuer||busy}>{busy?'Checking SEC filings…':'Check SEC filings'}</Button>
    </form>
    {error&&<p role="alert">{error}</p>}
    <div aria-live="polite">
      {result&&<section className="space-y-2" aria-label="SEC filing results">
        <h3>{issuers[result.issuer]} filings</h3>
        {result.kind==='available'?<>
          <p>Checked <time dateTime={new Date(result.checkedAt).toISOString()}>{utc.format(result.checkedAt)} UTC</time></p>
          {result.items.length>0?<ul className="list-disc space-y-1 pl-5">{result.items.map(item=>
            <li key={item.url}><a href={item.url} rel="noreferrer">Form {item.form}</a>{' · Filed '}
              <time dateTime={item.filedDate}>{filedDay.format(new Date(item.filedDate))}</time>
            </li>)}</ul>:<p>The SEC’s recent submissions for this company contained no matching forms.</p>}
          <a href={result.sourceUrl} rel="noreferrer">SEC submissions data</a>
        </>:<>
          <p>{result.reason==='configuration'?'Oron’s SEC reader needs an operator contact before it can check filings.':'Oron could not verify the SEC submissions for this company. Try again later.'}</p>
          <a href={result.sourceUrl} rel="noreferrer">Browse {issuers[result.issuer]} filings on SEC.gov</a>
        </>}
      </section>}
    </div>
  </Card>;
}
