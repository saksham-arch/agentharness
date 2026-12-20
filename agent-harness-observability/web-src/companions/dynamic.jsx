import React,{lazy,Suspense} from 'react'
export default function dynamic(load){
 const Component=lazy(()=>load().then(c=>({default:c})))
 return props=><Suspense fallback="Loading…"><Component {...props}/></Suspense>
}
