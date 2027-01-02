/** All long-lived effects belong to a single mounted editing surface. Network
 * writes retain their original immutable scope; only GETs are aborted on leave. */
export function createLifecycle(){
 const ctrl=new AbortController(), cleanups=new Set<()=>void>();
 const cleanup=(f:()=>void)=>{cleanups.add(f);return f};
 const alive=(f:Function)=> (...args:unknown[])=>{if(!ctrl.signal.aborted)f(...args)};
 return {
  signal:ctrl.signal,
  listen(target:EventTarget,type:string,listener:EventListener,opts?:boolean|AddEventListenerOptions){target.addEventListener(type,listener,opts);cleanup(()=>target.removeEventListener(type,listener,opts));},
  observeMutation(cb:MutationCallback){const observer=new MutationObserver(cb);cleanup(()=>observer.disconnect());return observer},
  observeResize(cb:ResizeObserverCallback){const observer=new ResizeObserver(cb);cleanup(()=>observer.disconnect());return observer},
  observePerformance(cb:PerformanceObserverCallback){const observer=new PerformanceObserver(cb);cleanup(()=>observer.disconnect());return observer},
  setTimeout(cb:Function,ms?:number){const id=window.setTimeout(alive(cb),ms);cleanup(()=>clearTimeout(id));return id},
  setInterval(cb:Function,ms?:number){const id=window.setInterval(alive(cb),ms);cleanup(()=>clearInterval(id));return id},
  requestAnimationFrame(cb:FrameRequestCallback){const id=window.requestAnimationFrame(alive(cb));cleanup(()=>cancelAnimationFrame(id));return id},
  async fetch(url:string,options?:RequestInit){
   if(ctrl.signal.aborted)throw new DOMException('Route disposed','AbortError');
   const method=options?.method??'GET';
   const signal=method==='GET'?options?.signal?AbortSignal.any([options.signal,ctrl.signal]):ctrl.signal:options?.signal;
   const response=await fetch(url,{...options,signal});
   if(ctrl.signal.aborted)throw new DOMException('Route disposed','AbortError');
   return response;
  },
  dispose(){ctrl.abort();for(const f of cleanups){try{f()}catch{}}cleanups.clear()}
 };
}
