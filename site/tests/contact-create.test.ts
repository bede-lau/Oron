import test from 'node:test';
import assert from 'node:assert/strict';
import {contactInput,contactCreateRequest,inspectContactsAccount,createReviewedContact,verifyContactCreation} from '../lib/oron/contact-create.ts';

const action=contactInput('Maya Chen','maya@example.org');
const execution='action-731';
const person={resourceName:'people/c718',names:[{displayName:'Maya Chen',unstructuredName:'Maya Chen'}],emailAddresses:[{value:'maya@example.org'}],clientData:[{key:'oron_contact_action',value:execution}]};
test('explicit contact command preserves name and single email, and does not turn a lookup into a mutation',()=>{
  for(const prompt of ['Create Google contact Maya Chen <maya@example.org>','Save a new contact “Maya Chen” with email maya@example.org.','Add a contact for Maya Chen, maya@example.org','Add Maya Chen (maya@example.org) to my Google contacts.'])assert.deepEqual(contactCreateRequest(prompt),action);
  assert.equal(contactCreateRequest("Find Maya Chen in my Google contacts"),null);
  assert.throws(()=>contactCreateRequest('Create Google contact Maya Chen'));
  assert.throws(()=>contactCreateRequest('Create contact Maya Chen <maya@example.org> and invite her'));
  assert.throws(()=>contactInput('Maya\nChen','maya@example.org'));
});
test('People create rechecks duplicates, sends the exact reviewed fields once, and independently verifies the marked resource',async()=>{
  const calls:string[]=[];
  const request=async(url:URL,init?:RequestInit,mutation?:boolean)=>{
    calls.push((init?.method??'GET')+' '+url.pathname);
    assert.equal(url.origin,'https://people.googleapis.com');
    if(url.pathname.endsWith(':searchContacts'))return {};
    if(url.pathname.endsWith(':createContact')){
      assert.equal(mutation,true);
      assert.deepEqual(JSON.parse(String(init?.body)),{names:[{unstructuredName:action.name}],emailAddresses:[{value:action.email}],clientData:[{key:'oron_contact_action',value:execution}]});
      return {resourceName:person.resourceName};
    }
    assert.equal(url.pathname,'/v1/'+person.resourceName);
    return person;
  };
  assert.equal((await createReviewedContact(action,execution,request)).verified,true);
  assert.deepEqual(calls,['GET /v1/people:searchContacts','GET /v1/people:searchContacts','GET /v1/people:searchContacts','POST /v1/people:createContact','GET /v1/people/c718']);
  for(const duplicate of [{...person,names:[{displayName:'Another Maya'}]}, {...person,emailAddresses:[{value:'other@example.org'}]}]){
    await assert.rejects(createReviewedContact(action,execution,async(url)=>{
      assert.ok(url.pathname.endsWith(':searchContacts'));
      return {results:[{person:duplicate}]};
    }),/already has this name or email/);
  }
});
test('ambiguous People transport reconciles only the reviewed action marker, exact fields, and current resource without another create',async()=>{
  let posts=0,visible=false;
  let current:Record<string,unknown>={...person};
  let found:Record<string,unknown>[]=[person];
  const request=async(url:URL,init?:RequestInit)=>{
    if(init?.method==='POST'){posts++;throw Object.assign(new Error('Ambiguous transport'),{outcome:'unknown'});}
    if(url.pathname.endsWith(':searchContacts'))return {results:visible&&url.searchParams.get('query') ? found.map(p=>({person:p})) : []};
    return current;
  };
  await assert.rejects(createReviewedContact(action,execution,request),/Ambiguous/);
  assert.equal(await verifyContactCreation(action,execution,request),null);
  visible=true;
  assert.equal((await verifyContactCreation(action,execution,request))?.externalId,person.resourceName);
  found=[person,{...person,resourceName:'people/c719'}];
  assert.equal(await verifyContactCreation(action,execution,request),null);
  for(current of [{...person,clientData:[]},{...person,names:[{displayName:'Changed name'}]},{...person,emailAddresses:[{value:'changed@example.org'}]},{...person,metadata:{deleted:true}}]){
    assert.equal(await verifyContactCreation(action,execution,request,person.resourceName),null);
  }
  assert.equal(posts,1);
});

test('address book review uses the authenticated People account identity without reading Gmail',async()=>{
  const target=await inspectContactsAccount(async url=>{
    assert.equal(url.href,'https://people.googleapis.com/v1/people/me?personFields=names');
    return {resourceName:'people/012345',names:[{displayName:'Test Student'}]};
  });
  assert.equal(target.id,'people/012345');
  assert.match(target.title,/Test Student/);
  await assert.rejects(inspectContactsAccount(async()=>({resourceName:'people/me'})),/verify the address book/);
});
