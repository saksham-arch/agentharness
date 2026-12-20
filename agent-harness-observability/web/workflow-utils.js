import { toast } from './lib.js'
export function downloadJson(name,value){
 const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
export async function copyLink(){try{await navigator.clipboard.writeText(location.href);toast('Link copied')}catch{toast('Copy the address from your browser','err')}}
