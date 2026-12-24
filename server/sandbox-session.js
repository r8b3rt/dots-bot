// The official browser sandbox reuses the literal gameId "sandbox" across
// tabs. Distinguish their trajectories by the ordered point history and our
// previous response. Never guess which concurrent board a request belongs to.
function prefix(a,b){
  return a.length<=b.length&&a.every((p,i)=>p[0]===b[i]?.[0]&&p[1]===b[i]?.[1]);
}
export function matchingSandboxGame(games,request,fingerprint){
  let best;
  for(const g of games){
    const same=g.session.field.width===request.field.width&&g.session.field.height===request.field.height&&
      g.sandboxYou===request.you;
    if(!same)continue;
    if(g.lastMoveNo===request.moveNo&&g.lastFingerprint===fingerprint)return g;
    if(g.session.endedAt!==undefined||request.moveNo<=g.lastMoveNo||!g.sandboxPoints)continue;
    const points=g.sandboxPoints,move=g.moves.get(g.lastMoveNo)?.response;
    if(!move||!prefix(points.red,request.points.red)||!prefix(points.blue,request.points.blue))continue;
    const next=request.points[request.you][points[request.you].length];
    if(next?.[0]!==move.x||next?.[1]!==move.y)continue;
    if(!best||g.pointCount>best.pointCount)best=g;
  }
  return best;
}
