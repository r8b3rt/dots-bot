import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openingAdvisorBudget} from './support/v6/opening-budget.js';
const request={field:{width:20,height:20},points:{red:[[9,9],[9,10],[9,11],[9,12],[4,12]],blue:[[10,10],[8,10],[8,11],[5,11]]},dead:{red:[],blue:[]},you:'blue',moveTimeoutMs:5000,timeLeftMs:900000};
test('extra opening search stays within configured allowance, arena move and clock share',()=>{
 assert.equal(openingAdvisorBudget(request,2000,3750),3750);
 assert.equal(openingAdvisorBudget(request,2000,10000),3750);
 assert.equal(openingAdvisorBudget({...request,timeLeftMs:650000},2000,3750),650000/196);
});
test('ordinary budget retained when disabled or unsupported',()=>{
 for(const r of [{...request,moveTimeoutMs:2000},{...request,moveTimeoutMs:4000},{...request,timeLeftMs:200000},{...request,field:{infinite:true}},{...request,field:{width:40,height:40}},{...request,dead:{red:[[9,9]],blue:[]}}, {...request,points:{red:[],blue:[]}}])assert.equal(openingAdvisorBudget(r,2000,3750),2000);
 assert.equal(openingAdvisorBudget(request,2000,0),2000);assert.equal(openingAdvisorBudget(request,2000,NaN),2000);assert.equal(openingAdvisorBudget(request,100,3750),100);
});
