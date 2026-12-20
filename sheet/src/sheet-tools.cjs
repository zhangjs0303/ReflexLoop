'use strict';

// The trusted host chooses the lesson and the next paste. It must also
// recheck the offer atomically when arming, canceling and consuming it.
const {z} = require('zod');

const offer = z.uuidv4({error:'Use a current offerId.'});
const count = z.number().int().min(0).max(500);
const outputSchema = z.strictObject({
  status:z.enum(['idle','offered','armed','running','done','held','canceled','expired']),
  offerId:offer.nullable(), written:count, held:count
});
const description = {
  status:'Read the local sheet draft state and counts. No table content is returned.',
  arm:'Arm the current owner-approved offer once for the next pasted sheet. Draft only.',
  cancel:'Cancel the matching pending sheet offer. This cannot undo completed edits.'
};

// Validate before producing either text or structured content. Never stringify
// a host object, serialize private errors or invoke an accessor to obtain a field.
function receipt(value) {
  const plain = value && typeof value==='object' &&
    [Object.prototype,null].includes(Object.getPrototypeOf(value));
  if (!plain || Reflect.ownKeys(value).length!==4) throw Error();
  const data = {};
  for (const key of Object.keys(outputSchema.shape)) {
    const d=Object.getOwnPropertyDescriptor(value,key);
    if (!d || !Object.hasOwn(d,'value')) throw Error();
    data[key]=d.value;
  }
  return outputSchema.parse(data);
}

function registerSheetTools(server,host) {
  let arming=false;
  for (const [name,desc] of Object.entries(description)) {
    const read=name==='status';
    // Supply a fixed message even for unknown keys. SDK input errors otherwise
    // echo their names to the client before the handler can redact them.
    const inputSchema=z.strictObject(read ? {} : {offerId:offer},{error:'Unexpected sheet arguments.'});
    server.registerTool('reflexloop_sheet_'+name,{
      description:desc,inputSchema,outputSchema,
      annotations:{readOnlyHint:read,destructiveHint:false,idempotentHint:read,openWorldHint:false}
    }, async (args,{signal})=>{
      let locked=false;
      try {
        signal.throwIfAborted();
        if (name==='arm') {
          if (arming) throw Error();
          arming=locked=true;
        }
        let data=receipt(await host.status());
        signal.throwIfAborted();
        if (!read) {
          const valid=name==='arm' ? ['offered'] : ['offered','armed','running'];
          if (args.offerId!==data.offerId || !valid.includes(data.status)) throw Error();
          data=receipt(await host[name](args.offerId));
          signal.throwIfAborted();
          if (data.offerId!==null && data.offerId!==args.offerId) throw Error();
        }
        return {structuredContent:data,content:[{type:'text',text:JSON.stringify(data)}]};
      } catch {
        return {isError:true,content:[{type:'text',text:'Sheet operation unavailable. Check the current offer.'}]};
      } finally {
        if (locked) arming=false;
      }
    });
  }
}

module.exports={registerSheetTools};
