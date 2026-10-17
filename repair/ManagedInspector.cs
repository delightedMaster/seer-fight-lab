using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Reflection;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Text.Json;
public static class ManagedInspector {
 static Dictionary<ushort,OpCode> ops=typeof(OpCodes).GetFields().Where(f=>f.FieldType==typeof(OpCode)).Select(f=>(OpCode)f.GetValue(null)).ToDictionary(o=>unchecked((ushort)o.Value));
 static string Full(MetadataReader r, TypeDefinition t)=>r.GetString(t.Namespace)+"."+r.GetString(t.Name);
 static string Resolve(MetadataReader r,int tok) {
  var h=MetadataTokens.Handle(tok);
  switch(h.Kind) {
   case HandleKind.UserString:return r.GetUserString((UserStringHandle)h);
   case HandleKind.TypeDefinition:return Full(r,r.GetTypeDefinition((TypeDefinitionHandle)h));
   case HandleKind.TypeReference:var tr=r.GetTypeReference((TypeReferenceHandle)h);return r.GetString(tr.Namespace)+"."+r.GetString(tr.Name);
   case HandleKind.MethodDefinition:var m=r.GetMethodDefinition((MethodDefinitionHandle)h);return Full(r,r.GetTypeDefinition(m.GetDeclaringType()))+"::"+r.GetString(m.Name);
   case HandleKind.FieldDefinition:var f=r.GetFieldDefinition((FieldDefinitionHandle)h);return Full(r,r.GetTypeDefinition(f.GetDeclaringType()))+"::"+r.GetString(f.Name);
   case HandleKind.MemberReference:var mr=r.GetMemberReference((MemberReferenceHandle)h);return Resolve(r,MetadataTokens.GetToken(mr.Parent))+"::"+r.GetString(mr.Name);
   case HandleKind.MethodSpecification:var ms=r.GetMethodSpecification((MethodSpecificationHandle)h);return Resolve(r,MetadataTokens.GetToken(ms.Method))+"<"+Convert.ToHexString(r.GetBlobBytes(ms.Signature))+">";
   default:return "token:"+tok.ToString("X8");
  }
 }
 public static void Export(string file,string filter,string output) {
  using(var stream=File.OpenRead(file)) using(var pe=new PEReader(stream)) {
   var r=pe.GetMetadataReader();var result=new List<object>();
   foreach(var th in r.TypeDefinitions) {
    var t=r.GetTypeDefinition(th);string name=Full(r,t);if(!name.Contains(filter,StringComparison.OrdinalIgnoreCase))continue;
    var fields=t.GetFields().Select(fh=>{var f=r.GetFieldDefinition(fh);return new {token=MetadataTokens.GetToken(fh),name=r.GetString(f.Name),signature=Convert.ToHexString(r.GetBlobBytes(f.Signature))};}).ToArray();
    var methods=new List<object>();
    foreach(var mh in t.GetMethods()) {
     var m=r.GetMethodDefinition(mh);var il=new List<object>();
     if(m.RelativeVirtualAddress!=0) {
      byte[] b=pe.GetMethodBody(m.RelativeVirtualAddress).GetILBytes();int p=0;
      while(p<b.Length) {
       int start=p;ushort code=b[p++];if(code==0xfe)code=(ushort)(0xfe00|b[p++]);var op=ops[code];object arg=null;int size=0;
       switch(op.OperandType) {
        case OperandType.InlineNone:break;
        case OperandType.ShortInlineI:arg=(sbyte)b[p];size=1;break;
        case OperandType.ShortInlineVar:arg=(int)b[p];size=1;break;
        case OperandType.InlineVar:arg=(int)BitConverter.ToUInt16(b,p);size=2;break;
        case OperandType.InlineI:arg=BitConverter.ToInt32(b,p);size=4;break;
        case OperandType.InlineI8:arg=BitConverter.ToInt64(b,p);size=8;break;
        case OperandType.ShortInlineR:arg=BitConverter.ToSingle(b,p);size=4;break;
        case OperandType.InlineR:arg=BitConverter.ToDouble(b,p);size=8;break;
        case OperandType.ShortInlineBrTarget:arg=p+1+(sbyte)b[p];size=1;break;
        case OperandType.InlineBrTarget:arg=p+4+BitConverter.ToInt32(b,p);size=4;break;
        case OperandType.InlineSwitch:int n=BitConverter.ToInt32(b,p);size=4+4*n;arg=Enumerable.Range(0,n).Select(i=>p+size+BitConverter.ToInt32(b,p+4+4*i)).ToArray();break;
        default:int tok=BitConverter.ToInt32(b,p);arg=new {token=tok,name=Resolve(r,tok)};size=4;break;
       }
       p+=size;il.Add(new {offset=start,op=op.Name,arg});
      }
     }
     methods.Add(new {token=MetadataTokens.GetToken(mh),name=r.GetString(m.Name),signature=Convert.ToHexString(r.GetBlobBytes(m.Signature)),il});
    }
    result.Add(new {name,token=MetadataTokens.GetToken(th),fields,methods});
   }
   File.WriteAllText(output,JsonSerializer.Serialize(result,new JsonSerializerOptions{WriteIndented=true}));
   Console.WriteLine("Exported "+result.Count+" types to "+output);
  }
 }
 public static void FindCalls(string file,string filter,string output) {
  using(var stream=File.OpenRead(file)) using(var pe=new PEReader(stream)) {
   var r=pe.GetMetadataReader();var result=new List<object>();
   foreach(var th in r.TypeDefinitions) {var t=r.GetTypeDefinition(th);
    foreach(var mh in t.GetMethods()) {var m=r.GetMethodDefinition(mh);if(m.RelativeVirtualAddress==0)continue;
     byte[] b=pe.GetMethodBody(m.RelativeVirtualAddress).GetILBytes();int p=0;
     while(p<b.Length) {int start=p;ushort code=b[p++];if(code==0xfe)code=(ushort)(0xfe00|b[p++]);var op=ops[code];int size=0;
      switch(op.OperandType) {
       case OperandType.InlineNone:break;
       case OperandType.ShortInlineI:case OperandType.ShortInlineVar:case OperandType.ShortInlineBrTarget:size=1;break;
       case OperandType.InlineVar:size=2;break;
       case OperandType.InlineI8:case OperandType.InlineR:size=8;break;
       case OperandType.InlineSwitch:size=4+4*BitConverter.ToInt32(b,p);break;
       default:size=4;break;
      }
      if(op.OperandType==OperandType.InlineMethod) {string target=Resolve(r,BitConverter.ToInt32(b,p));if(target.Contains(filter,StringComparison.OrdinalIgnoreCase))result.Add(new {type=Full(r,t),method=r.GetString(m.Name),offset=start,target});}
      p+=size;
     }
    }
   }
   File.WriteAllText(output,JsonSerializer.Serialize(result,new JsonSerializerOptions{WriteIndented=true}));Console.WriteLine("Found "+result.Count+" calls");
  }
 }
}
