// @ts-ignore
import { describe, expect, test } from "bun:test";
import { annualFreeMonths, inviteInputSchema, normalizeSlowmode, paidBypassesPostingLevelGate, updateInputSchema } from "../src/rules";
import { checkSpam, parseWatchedWords } from "../src/spam";
describe("control map",()=>{
 test("paid bypass posting level gate only",()=>{expect(paidBypassesPostingLevelGate("premium")).toBe(true);expect(paidBypassesPostingLevelGate("vip",true)).toBe(false);expect(paidBypassesPostingLevelGate("standard")).toBe(false);});
 test("watched/broadcast presets; trial fields gone (LT-14)",()=>{const p=updateInputSchema.parse({name:"x",description:"",broadcast_min_interval_hours:168});expect(p.broadcast_min_interval_hours).toBe(168);expect(()=>updateInputSchema.parse({name:"x",description:"",broadcast_min_interval_hours:5})).toThrow();expect("trial_days" in updateInputSchema.parse({name:"x",description:"",trial_days:14} as never)).toBe(false);});
 test("recap schedule presets",()=>{const p=updateInputSchema.parse({name:"x",description:"",recap_weekly_day:1,recap_weekly_hour:7});expect(p.recap_weekly_day).toBe(1);expect(p.recap_weekly_hour).toBe(7);expect(()=>updateInputSchema.parse({name:"x",description:"",recap_weekly_hour:24})).toThrow();});
 test("slowmode preset lock",()=>{expect(normalizeSlowmode(300)).toBe(300);expect(normalizeSlowmode(123)).toBe(0);});
 test("invite 0 never",()=>{expect(inviteInputSchema.parse({action:"create",expires_days:0}).expires_days).toBe(0);});
 test("watched words",()=>{expect(parseWatchedWords("Judi Online, pinjol")).toEqual(["judi online","pinjol"]);expect(checkSpam("ayo judi online",{watchedWords:["judi online"]}).hold).toBe(true);});
 test("annual badge computed",()=>{expect(annualFreeMonths(49000,490000)).toBe(2);expect(annualFreeMonths(49000,588000)).toBe(0);});
});
