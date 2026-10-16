import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregateMetrics, type MetricsOutcome} from '../lib/oron/metrics.ts';

test('aggregates only bounded model outcome metadata and marks unknown cost unavailable',()=>{
 const result=aggregateMetrics([
  ({model:'gpt-6-sol',result:'answered',usage:{input_tokens:120,output_tokens:24},latencyMs:100,costUsd:null,createdAt:'2026-10-10T10:00:00.000Z',objective:'private question',owner:'private-owner'} as MetricsOutcome),
  {model:'gpt-6-sol',result:'failure',usage:{input_tokens:30},latencyMs:250.25,costUsd:0.0004,createdAt:'2026-10-11T10:00:00.000Z'},
  {model:'gpt-6-luna',result:'answered',usage:null,latencyMs:null,costUsd:0.00123456,createdAt:1791712800000},
 ]);
 assert.deepEqual(result.coverage,{firstSeen:'2026-10-10T10:00:00.000Z',lastSeen:'2026-10-11T10:00:00.000Z'});
 assert.equal(result.sampleSize,3);
 assert.match(result.sampleDescription,/not lifetime totals/);
 assert.deepEqual(result.models[0],{model:'gpt-6-sol',totalRequests:2,failedRequests:1,avgLatencyMs:175.125,p95LatencyMs:250.25,latencySamples:2,inputTokens:150,inputTokenSamples:2,cachedInputTokens:null,cachedInputTokenSamples:0,cacheWriteTokens:null,cacheWriteTokenSamples:0,outputTokens:24,outputTokenSamples:1,costUsd:0.0004,costSamples:1});
 assert.deepEqual(result.models[1],{model:'gpt-6-luna',totalRequests:1,failedRequests:0,avgLatencyMs:null,p95LatencyMs:null,latencySamples:0,inputTokens:null,inputTokenSamples:0,cachedInputTokens:null,cachedInputTokenSamples:0,cacheWriteTokens:null,cacheWriteTokenSamples:0,outputTokens:null,outputTokenSamples:0,costUsd:0.001235,costSamples:1});
 assert.equal(JSON.stringify(result).includes('private question'),false);
 assert.equal(JSON.stringify(result).includes('private-owner'),false);
});

test('empty input and models without observed numeric metrics remain unavailable',()=>{
 assert.deepEqual(aggregateMetrics([]),{
  sampleLimit:100,sampleSize:0,sampleDescription:'Latest 100 recorded outcomes at most; figures describe this sample, not lifetime totals.',
  coverage:{firstSeen:null,lastSeen:null},models:[],phases:[],
 });
 const result=aggregateMetrics([{model:'model-a',result:'failure',usage:{input_tokens:-1,output_tokens:'20'},latencyMs:-4,costUsd:-0.5,createdAt:'bad-date'}]);
 assert.deepEqual(result.coverage,{firstSeen:null,lastSeen:null});
 assert.deepEqual(result.models[0],{model:'model-a',totalRequests:1,failedRequests:1,avgLatencyMs:null,p95LatencyMs:null,latencySamples:0,inputTokens:null,inputTokenSamples:0,cachedInputTokens:null,cachedInputTokenSamples:0,cacheWriteTokens:null,cacheWriteTokenSamples:0,outputTokens:null,outputTokenSamples:0,costUsd:null,costSamples:0});
 assert.deepEqual(aggregateMetrics([{model:'model-a',result:'answered',createdAt:1e30}]).coverage,{firstSeen:null,lastSeen:null});
});

test('caps the sample and ignores malformed or negative numeric values',()=>{
 const result=aggregateMetrics([
  {model:'first',result:'answered',usage:{input_tokens:1,output_tokens:2},latencyMs:20,costUsd:0.2,createdAt:1000},
  {model:'second',result:'failure',usage:{input_tokens:Infinity,output_tokens:4.5},latencyMs:NaN,costUsd:Infinity,createdAt:1e30},
  {model:'third',result:'answered',usage:{input_tokens:999},latencyMs:10,costUsd:2,createdAt:3000},
 ],2);
 assert.equal(result.sampleSize,2);
 assert.equal(result.sampleLimit,2);
 assert.deepEqual(result.models.map(({model})=>model),['first','second']);
 assert.deepEqual(result.coverage,{firstSeen:'1970-01-01T00:00:01.000Z',lastSeen:'1970-01-01T00:00:01.000Z'});
 assert.deepEqual(result.models[1],{model:'second',totalRequests:1,failedRequests:1,avgLatencyMs:null,p95LatencyMs:null,latencySamples:0,inputTokens:null,inputTokenSamples:0,cachedInputTokens:null,cachedInputTokenSamples:0,cacheWriteTokens:null,cacheWriteTokenSamples:0,outputTokens:null,outputTokenSamples:0,costUsd:null,costSamples:0});
});

test('aggregates valid cache token counts without creating cost and ignores invalid cache fields',()=>{
 const result=aggregateMetrics([
  {model:'gpt-6-sol',usage:{input_tokens:100,input_tokens_details:{cached_tokens:0,cache_write_tokens:12}},costUsd:null},
  {model:'gpt-6-sol',usage:{input_tokens:40,input_tokens_details:{cached_tokens:10,cache_write_tokens:0}}},
  {model:'gpt-6-sol',usage:{input_tokens_details:{cached_tokens:-1,cache_write_tokens:1.5}}},
  {model:'gpt-6-sol',usage:{input_tokens_details:{cached_tokens:Infinity,cache_write_tokens:'20'}}},
 ]);
 assert.deepEqual(result.models[0],{
  model:'gpt-6-sol',totalRequests:4,failedRequests:0,avgLatencyMs:null,p95LatencyMs:null,latencySamples:0,
  inputTokens:140,inputTokenSamples:2,cachedInputTokens:10,cachedInputTokenSamples:2,cacheWriteTokens:12,cacheWriteTokenSamples:2,
  outputTokens:null,outputTokenSamples:0,costUsd:null,costSamples:0,
 });
});

test('aggregates only whitelisted finite phase timings from the bounded sample',()=>{
 const result=aggregateMetrics([
  {model:'first',phaseTimings:{conversation:10,workspace_read:0,private_phase:99,synthesis:-1,append:'2'}},
  {model:'second',phaseTimings:{conversation:30,workspace_read:15,document_retrieval:Infinity}},
  {model:'third',phaseTimings:{conversation:900,validation:5}},
 ],2);
 assert.deepEqual(result.phases,[
  {phase:'conversation',samples:2,avgMs:20,p95Ms:30},
  {phase:'workspace_read',samples:2,avgMs:7.5,p95Ms:15},
 ]);
 assert.equal(JSON.stringify(result).includes('private_phase'),false);
 assert.equal(JSON.stringify(result).includes('900'),false);
});
