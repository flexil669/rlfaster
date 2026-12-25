"use strict";
const byId=id=>document.getElementById(id);
const fmt=(n,d=2)=>Number(n).toLocaleString("fr-FR",{maximumFractionDigits:d});
function sessionMetrics(matches,wins,goals,shots,assists,saves){
 const inputs=[matches,wins,goals,shots,assists,saves];
 if(!inputs.every(x=>Number.isSafeInteger(x)&&x>=0)||matches<=0||wins>matches)throw Error("Vérifie les valeurs : les matchs doivent être supérieurs à zéro et les victoires ne peuvent pas dépasser les matchs.");
 return {matches,wins,goals,shots,assists,saves,winrate:wins/matches*100,conversion:shots>0?goals/shots*100:null,goalsPer:goals/matches,shotsPer:shots/matches,assistsPer:assists/matches,savesPer:saves/matches};
}
const mmrForm=byId("mmr-form");
if(mmrForm){
 mmrForm.addEventListener("submit",e=>{e.preventDefault();if(!mmrForm.reportValidity())return;const before=byId("mmr-before").valueAsNumber,after=byId("mmr-after").valueAsNumber;if(!Number.isFinite(before)||!Number.isFinite(after))return;const delta=after-before;byId("mmr-result").textContent=(delta>0?"+":"")+fmt(delta,0)+" MMR";});
}
const form=byId("session-form");
if(form){
 let last=null;
 const error=byId("session-error"),out=byId("session-results"),comment=byId("session-comment"),exportBtn=byId("session-export");
 const names=["matches","wins","goals","shots","assists","saves"];
 function refresh(){
  try{
   last=sessionMetrics(...names.map(name=>form.elements.namedItem(name).valueAsNumber));
   const m=last;
   byId("calc-winrate").textContent=fmt(m.winrate,1)+" %";
   byId("calc-conversion").textContent=m.conversion===null?"Non calculable":fmt(m.conversion,1)+" %";
   for(const [id,value] of [["calc-goals",m.goalsPer],["calc-shots",m.shotsPer],["calc-assists",m.assistsPer],["calc-saves",m.savesPer]])byId(id).textContent=fmt(value);
   let msg=m.wins+" victoire"+(m.wins===1?"":"s")+" en "+m.matches+" match"+(m.matches===1?"":"s")+". ";
   if(m.matches<5)msg+="La série est très courte : évite une conclusion définitive. ";
   if(m.shots===0)msg+="Sans tir enregistré, la conversion ne peut pas être calculée. ";
   if(m.goals>m.shots)msg+="Les buts dépassent les tirs : vérifie que les deux totaux proviennent de la même source et période. ";
   msg+="Compare avec une autre session du même mode.";
   comment.textContent=msg;error.hidden=true;out.hidden=false;comment.hidden=false;exportBtn.disabled=false;
  }catch(e){last=null;error.textContent=e.message;error.hidden=false;out.hidden=true;comment.hidden=true;exportBtn.disabled=true;}
 }
 form.addEventListener("submit",event=>{event.preventDefault();if(form.reportValidity())refresh();});
 form.addEventListener("input",()=>{refresh();});
 form.addEventListener("reset",()=>setTimeout(refresh,0));
 exportBtn.addEventListener("click",()=>{if(!last)return;const m=last;const rows=[["Mesure","Valeur"],["Matchs",m.matches],["Victoires",m.wins],["Buts",m.goals],["Tirs",m.shots],["Passes",m.assists],["Arrets",m.saves],["Taux de victoire (%)",m.winrate.toFixed(2)],["Conversion (%)",m.conversion===null?"":m.conversion.toFixed(2)],["Buts par match",m.goalsPer.toFixed(2)],["Tirs par match",m.shotsPer.toFixed(2)],["Passes par match",m.assistsPer.toFixed(2)],["Arrets par match",m.savesPer.toFixed(2)]];
 const blob=new Blob(["\uFEFF"+rows.map(row=>row.join(";")).join("\r\n")],{type:"text/csv;charset=utf-8"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download="rlfaster-bilan-session.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});
 refresh();
}
const checklist=byId("replay-check");
if(checklist){
 const checks=[...checklist.querySelectorAll('input[type="checkbox"]')];
 const update=()=>byId("replay-progress").textContent=checks.filter(c=>c.checked).length+"/"+checks.length+" vérifications";
 checklist.addEventListener("change",update);byId("replay-reset").addEventListener("click",()=>{checks.forEach(c=>c.checked=false);update();});update();
}