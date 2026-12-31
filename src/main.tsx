import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App';
import './style.css';
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);

// Static app assets only; user files and jobs use local storage explicitly.
if(import.meta.env.PROD&&"serviceWorker" in navigator&&window.isSecureContext){ const register=()=>{void navigator.serviceWorker.register("/sw.js").catch(()=>{/* online app remains usable if browser storage lacks space */})}; if(document.readyState==="complete")register();else window.addEventListener("load",register,{once:true}); }
