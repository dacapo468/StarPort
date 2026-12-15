'use strict';
// Loaded synchronously in <head>, so the saved theme is applied before the first paint.
globalThis.StarportTheme=(()=>{
  const themes={sea:'#0a1321',port:'#05070c','deep-space':'#0c0f13',light:'#faf9f7'};
  let theme='sea';
  try{const saved=localStorage.getItem('starport-theme');if(Object.hasOwn(themes,saved))theme=saved;}catch{}
  function apply(value){
    theme=Object.hasOwn(themes,value)?value:'sea';
    document.documentElement.dataset.theme=theme;
    const light=theme==='light';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',themes[theme]);
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content',light?'light':'dark');
    const wallpaperSetting=document.querySelector('#chat-wallpaper-setting');
    if(wallpaperSetting)wallpaperSetting.hidden=light;
    for(const button of document.querySelectorAll('[data-theme-choice]'))button.setAttribute('aria-pressed',String(button.dataset.themeChoice===theme));
  }
  function set(value){if(!Object.hasOwn(themes,value))return;apply(value);try{localStorage.setItem('starport-theme',theme);}catch{}}
  apply(theme);
  // Chat wallpaper is off by default (welcome screen keeps its wallpaper); themes without wallpaper (light) show none.
  let chatWallpaper=false;
  try{chatWallpaper=localStorage.getItem('starport-chat-wallpaper')==='on';}catch{}
  function applyChatWallpaper(value){
    chatWallpaper=Boolean(value);
    document.documentElement.dataset.chatWallpaper=chatWallpaper?'on':'off';
    for(const button of document.querySelectorAll('[data-chat-wallpaper-toggle]'))button.setAttribute('aria-checked',String(chatWallpaper));
  }
  function setChatWallpaper(value){applyChatWallpaper(value);try{localStorage.setItem('starport-chat-wallpaper',chatWallpaper?'on':'off');}catch{}}
  applyChatWallpaper(chatWallpaper);
  globalThis.window?.addEventListener?.('storage',event=>{
    if(event.storageArea===localStorage && (event.key==='starport-theme' || event.key===null))apply(localStorage.getItem('starport-theme'));
    if(event.storageArea===localStorage && (event.key==='starport-chat-wallpaper' || event.key===null))applyChatWallpaper((event.key===null?localStorage.getItem('starport-chat-wallpaper'):event.newValue)==='on');
  });
  // A collapsed sidebar stays collapsed from the first paint too; app-layout.js toggles it.
  try{if(localStorage.getItem('starport-sidebar-collapsed')==='1')document.documentElement.dataset.sidebar='collapsed';}catch{}
  document.addEventListener('DOMContentLoaded',()=>{
    for(const button of document.querySelectorAll('[data-theme-choice]'))button.addEventListener('click',()=>set(button.dataset.themeChoice));
    for(const button of document.querySelectorAll('[data-chat-wallpaper-toggle]'))button.addEventListener('click',()=>setChatWallpaper(!chatWallpaper));
    apply(theme);applyChatWallpaper(chatWallpaper);
  });
  return {get theme(){return theme;},set,get chatWallpaper(){return chatWallpaper;},setChatWallpaper};
})();
