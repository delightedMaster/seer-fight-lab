import {analyzeStrategy} from './strategy.mjs';
self.onmessage=async({data:{id,state,data,options}})=>{
  try{
    const result=await analyzeStrategy(state,data,{...options,onProgress:progress=>self.postMessage({id,progress}),yieldControl:()=>new Promise(resolve=>setTimeout(resolve,0))});
    self.postMessage({id,result});
  }catch(error){self.postMessage({id,error:error.message});}
};
