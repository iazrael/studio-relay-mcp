// Adapter over an *existing* queue. No constructor, writable store or browser handle crosses the boundary.
import {expectedModel,resolveJobPlan} from './src/config.mjs';
import {flowPlan} from './src/flow.mjs';
import {availableActions,performAction} from './src/queue-actions.mjs';

// Preserve identity between polls (the workbench invalidates SSE views when the owner changes).
export function workbenchExecutor(peek) {
  let previous, port;
  return () => {
    const owner=peek();
    if (!owner) { previous=port=undefined; return; }
    if (owner===previous) return port;
    previous=owner;
    port=Object.freeze({
      get closing(){return Boolean(owner.closing);},
      get available(){return !owner.closing && !owner.browserClosing;},
      get artifactRoot(){return owner.studio.root;},
      paused:platform=>Boolean(owner.paused?.has(platform)),
      model:kind=>expectedModel(owner.config[kind],kind),
      plan:(kind,args)=>kind==='flow_video' ? flowPlan(owner.config,kind,args) : resolveJobPlan(owner.config,kind,args),
      job:id=>owner.db?.get(id),
      submit:(kind,args)=>owner.submit(kind,args),
      actions:id=>availableActions(owner.db.get(id),owner),
      perform:(id,action,fingerprint)=>performAction(owner,id,action,fingerprint),
    });
    return port;
  };
}
