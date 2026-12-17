/**
 * ADR 20260907-in-your-hands: use the device's body text size where WebKit exposes it (`font: -apple-system-body`), without lowering DiveDay's floor.
 * Runs inline in <head> before paint; the hidden probe is always removed. Take the larger baseline rather than compounding a larger browser default. No UA sniffing, storage or network.
 */
export function deviceTextSizeScript(): string {
  return '(function(){var p;try{if(!CSS.supports("font","-apple-system-body"))return;p=document.createElement("span");p.setAttribute("data-device-text-probe","");p.setAttribute("aria-hidden","true");p.style.cssText="all:initial;position:absolute;visibility:hidden;font:-apple-system-body";var r=document.documentElement;r.appendChild(p);var n=parseFloat(getComputedStyle(p).fontSize);var b=parseFloat(getComputedStyle(r).fontSize);var t=n/17*16;if(Number.isFinite(n)&&n>17&&Number.isFinite(b)&&b>0&&t>b){r.style.fontSize=(t/b*100)+"%";r.setAttribute("data-device-text-size","upward")}}catch(e){}finally{if(p)p.remove()}})()';
}
