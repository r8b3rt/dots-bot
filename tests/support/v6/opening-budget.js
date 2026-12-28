// Optional extra search time is restricted to the early quiet finite-board
// regime. It never removes the original limit or the arena clock reserve.
import {responseLimit,requestBudget} from '../../../bot/time-budget.js';
export function openingAdvisorBudget(request,limit=responseLimit(),extra=Number(process.env.DOTS_OPENING_ADVISOR_MS??0)){
 const ordinary=requestBudget(request,limit);
 const w=request.field?.width,h=request.field?.height,n=w*h,occ=(request.points?.red?.length??0)+(request.points?.blue?.length??0);
 if(!Number.isSafeInteger(extra)||extra<=ordinary||limit<1800||limit>2100||request.field?.infinite||!Number.isInteger(w)||!Number.isInteger(h)||w<1||w>30||h<1||n<100||n>625||occ<8||occ>Math.sqrt(n)*.9||
   !Number.isFinite(request.moveTimeoutMs)||request.moveTimeoutMs<4500||!Number.isFinite(request.timeLeftMs)||
   (request.dead?.red?.length??0)!==(request.dead?.blue?.length??0))return ordinary;
 const share=request.timeLeftMs/Math.max(1,Math.ceil((n-occ)/2));
 const total=Math.min(extra,3750,request.moveTimeoutMs-500,share);
 return total>=3000?Math.max(ordinary,total):ordinary;
}
