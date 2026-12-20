// Synthetic @opencode/client 2.6.4 SessionContextOutput. No live prompts or provider data.
export const fixture = [
  {id:'msg_a', type:'user', time:{created:1797700000000}, text:'Test the changes.'},
  {id:'msg_b', type:'system', time:{created:1797700000010}, text:'sensitive-system'},
  {id:'msg_c', type:'synthetic', time:{created:1797700000020}, text:'sensitive-synthetic'},
  {id:'msg_d', type:'assistant', agent:'build', model:{providerID:'example',id:'model'}, finish:'tool-calls',
    tokens:{input:120,output:40,reasoning:5,cache:{read:15,write:10}},
    time:{created:1797700000030, firstToken:1797700000190, streamed:1797700000310, completed:1797700000840},
    content:[
      {type:'reasoning',text:'sensitive-reasoning'},
      {type:'tool',id:'call_1',name:'shell',time:{created:1797700000200,ran:1797700000300,completed:1797700000800},
        state:{status:'completed',input:{command:'cd sensitive-directory && python -m pytest && npm run dev'},
          content:[{type:'text',text:'sensitive-output'}]}},
      {type:'tool',id:'call_2',name:'websearch',time:{created:1797700000230,ran:1797700000310,completed:1797700000840},
        state:{status:'completed',input:{query:'sensitive-query'},metadata:{provider:'example'},
          content:[{type:'text',text:'## [Ignored](https://sensitive.example.com/path)'}]}},
    ]},
  {id:'msg_e', type:'assistant', agent:'build', model:{providerID:'example',id:'model'}, finish:'stop',
    tokens:{input:100,output:20,reasoning:4,cache:{read:12,write:7}},
    time:{created:1797700000860,firstToken:1797700000990,streamed:1797700001140,completed:1797700001150},
    content:[{type:'text',text:'All tests passed.'}]},
  {id:'msg_f', type:'idle', outcome:'succeeded', time:{created:1797700001160}},
];
