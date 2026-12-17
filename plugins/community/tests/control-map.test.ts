// @ts-ignore
import { describe, expect, test } from "bun:test";
import { annualFreeMonths, inviteInputSchema, normalizeSlowmode, paidBypassesPostingLevelGate, updateInputSchema } from "../src/rules";
import { checkSpam, parseWatchedWords } from "../src/spam";
describe("control map",()=>{
 test("paid bypass posting level gate only",()=>{expect(paidBypassesPostingLevelGate("premium")).toBe(true);expect(paidBypassesPostingLevelGate("vip",true)).toBe(false);expect(paidBypassesPostingLevelGate("standard")).toBe(false);});
 test("trial/watched/broadcast presets",()=>{const p=updateInputSchema.parse({name:"x",description:"",trial_days:14,trial_tier:"vip",broadcast_min_interval_hours:168});expect(p.trial_days).toBe(14);expect(()=>updateInputSchema.parse({name:"x",description:"",trial_days:5})).toThrow();});
 test("slowmode preset lock",()=>{expect(normalizeSlowmode(300)).toBe(300);expect(normalizeSlowmode(123)).toBe(0);});
 test("invite 0 never",()=>{expect(inviteInputSchema.parse({action:"create",expires_days:0}).expires_days).toBe(0);});
 test("watched words",()=>{expect(parseWatchedWords("Judi Online, pinjol")).toEqual(["judi online","pinjol"]);expect(checkSpam("ayo judi online",{watchedWords:["judi online"]}).hold).toBe(true);});
 test("annual badge computed",()=>{expect(annualFreeMonths(49000,490000)).toBe(2);expect(annualFreeMonths(49000,588000)).toBe(0);});
});
