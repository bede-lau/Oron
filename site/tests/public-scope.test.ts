import assert from 'node:assert/strict';
import test from 'node:test';
import {publicOnlyScope} from '../lib/oron/public-scope';

test('an explicit public-web-only scope is recognised, and a mixed or private ask is not',()=>{
 for(const text of [
  'New topic. Use only the public web for this question. Read NASA JPL’s https://ssd.jpl.nasa.gov/planets/phys_par.html and compare the mean radii of Jupiter and Saturn',
  'Using just the public web, how tall is Everest?',
  'Public web only: who won the 1966 World Cup?',
  'What is the boiling point of ethanol? No personal context',
  'Compare Earth and Mars. Do not use my personal data',
  'Search only the public web, not my notes, for the tallest building',
  'Use only the public web. Don’t use my notes. How tall is Everest?',
 ])assert.equal(publicOnlyScope(text),true,text);
 for(const text of [
  'Research the public web and compare Earth and Mars',
  'Compare the mean radii of Jupiter and Saturn',
  'Use only the public web and my notes to plan the trip',
  'Use only the public web to check what is in my inbox',
  'Use only the public web. What did we discussed earlier about Mars?',
  'Use only the public web for my calendar this week',
  'Use only the public web and remember that I prefer miles',
  'Use only the public web. Don’t use my notes but check my inbox.',
  'Use only the public web, not my notes and my calendar for Friday',
  'Public web only, without my saved memory, then search our drive for the plan',
 ])assert.equal(publicOnlyScope(text),false,text);
});
