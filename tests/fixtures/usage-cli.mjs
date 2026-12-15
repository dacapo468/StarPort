const mode=process.env.STARPORT_USAGE_FIXTURE_MODE;
if(process.argv[2]==='usage'&&mode==='json'){
  console.log(JSON.stringify({status:'SUCCESS',response:'Model quota: 81%'}));process.exit(0);
}
if(process.argv[2]==='usage'&&mode==='groups'){
  console.log(JSON.stringify({plan_name:'Pro',quota_note:'Native quota snapshot',email:'hidden@example.test',groups:[
    {display_name:'Gemini',buckets:[
      {window:'Five hour',remaining_percentage:81,reset_time:'2027-01-01T00:00:00Z'},
      {display_name:'Weekly',used_percentage:65,reset_in_seconds:1800},
      {label:'Other',remaining_fraction:0.25},
      {label:'Unknown'}
    ]}
  ]}));process.exit(0);
}
if(process.argv[2]==='usage'&&mode==='quotas'){
  console.log(JSON.stringify({quotas:[{label:'Fixture',used_percentage:0}]}));process.exit(0);
}
if(process.argv[2]==='usage'&&mode==='legacy'){
  console.error('unknown command "usage"');process.exit(1);
}
if(mode==='silent')console.error('Print mode: not authenticated, trying silent auth');
if(mode==='login'){console.log('Authentication required. Please visit the URL to log in:');setInterval(()=>{},1000);}
else if(mode==='timeout')setInterval(()=>{},1000);
else{console.log('\u001b[32mModel quota: 81% remaining\u001b[0m\nResets in 3h\n<img src=x onerror=alert(1)>');}
