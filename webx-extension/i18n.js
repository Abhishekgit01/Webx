/* Webx Shared 8-Language i18n Dictionary (EN + 7 Indian Languages).
 * Zero innerHTML/eval, backed by chrome.storage.local ("webx_lang") with live storage sync.
 */
(function (root) {
  "use strict";

  if (root.__webxI18n) return;

  const LANGUAGES = [
    { code: "en", name: "English", badge: "EN", bcp47: "en-IN" },
    { code: "kn", name: "ಕನ್ನಡ", badge: "ಕನ್ನಡ", bcp47: "kn-IN" },
    { code: "hi", name: "हिन्दी", badge: "हिन्दी", bcp47: "hi-IN" },
    { code: "ta", name: "தமிழ்", badge: "தமிழ்", bcp47: "ta-IN" },
    { code: "te", name: "తెలుగు", badge: "తెలుగు", bcp47: "te-IN" },
    { code: "ml", name: "മലയാളം", badge: "മലയാളം", bcp47: "ml-IN" },
    { code: "mr", name: "मराठी", badge: "मराठी", bcp47: "mr-IN" },
    { code: "bn", name: "বাংলা", badge: "বাংলা", bcp47: "bn-IN" },
  ];

  const VALID_CODES = new Set(LANGUAGES.map((l) => l.code));

  const DICT = {
    en: {
      explain: "Explain",
      speaking_stop: "Speaking… (Stop)",
      comfort_lens: "Comfort Lens",
      xray: "X-Ray",
      compare_tabs: "Compare Tabs",
      learn_first: "Learn First",
      dry_run: "Dry-Run",
      min_read: "~{n} min read",
      explained_page: "Explained page",
      stopped: "Stopped.",
      xray_summary: "X-Ray: {traps} traps · {dark} dark patterns · {memory} memory conflicts",
      speak_summary: "Speak Summary",
      dismiss_esc: "Dismiss (Esc)",
      locate_on_page: "Locate on Page",
      xray_clear: "X-Ray Clear: 0 hidden traps detected",
      prev: "Prev",
      pause: "Pause",
      resume: "Resume",
      next: "Next",
      stop_esc: "Stop (Esc)",
      beat_xy: "Beat {x}/{y}",
      best_overall: "Best Overall",
      runner_up: "Runner-Up",
      re_rank: "Re-Rank",
      jump_to_tab: "Jump to Tab",
      speak_verdict: "Speak Verdict",
      already_known: "Already Known",
      got_it: "Got it ✓",
      listen: "🔊 Listen",
      tab_live: "Live",
      tab_vault: "Vault",
      tab_skills: "Skills",
      status_ready: "Ready",
      voice_on: "Voice on",
      voice_off: "Voice off",
      cmd_placeholder: "Say anything — e.g. 'Explain this', 'Clean page', 'Jump to…'",
      plan_btn: "Plan",
      vault_unlock: "Unlock",
      vault_lock: "Lock",
      vault_fill: "Fill Form",
      skill_record: "Record Skill",
      skill_stop_save: "Stop & Save",
      skill_replay: "Replay Skill",
    },
    kn: {
      explain: "ವಿವರಿಸಿ",
      speaking_stop: "ಮಾತನಾಡುತ್ತಿದೆ… (ನಿಲ್ಲಿಸಿ)",
      comfort_lens: "ಸುಲಭ ಓದು",
      xray: "ಎಕ್ಸ್-ರೇ",
      compare_tabs: "ಟ್ಯಾಬ್ ಹೋಲಿಸಿ",
      learn_first: "ಮೊದಲು ಕಲಿಯಿರಿ",
      dry_run: "ಡ್ರೈ-ರನ್",
      min_read: "~{n} ನಿಮಿಷ ಓದು",
      explained_page: "ಪುಟ ವಿವರಿಸಲಾಗಿದೆ",
      stopped: "ನಿಲ್ಲಿಸಲಾಗಿದೆ.",
      xray_summary: "ಎಕ್ಸ್-ರೇ: {traps} ಬಲೆಗಳು · {dark} ಡಾರ್ಕ್ ಪ್ಯಾಟರ್ನ್ · {memory} ಸ್ಮರಣೆ ವ್ಯತ್ಯಾಸ",
      speak_summary: "ಸಾರಾಂಶ ಕೇಳಿ",
      dismiss_esc: "ಮುಚ್ಚಿ (Esc)",
      locate_on_page: "ಪುಟದಲ್ಲಿ ತೋರಿಸಿ",
      xray_clear: "ಎಕ್ಸ್-ರೇ ಸ್ವಚ್ಛ: 0 ಗುಪ್ತ ಬಲೆಗಳು",
      prev: "ಹಿಂದಿನದು",
      pause: "ವಿರಾಮ",
      resume: "ಮುಂದುವರಿಸಿ",
      next: "ಮುಂದಿನದು",
      stop_esc: "ನಿಲ್ಲಿಸಿ (Esc)",
      beat_xy: "ಹಂತ {x}/{y}",
      best_overall: "ಅತ್ಯುತ್ತಮ",
      runner_up: "ಎರಡನೇ ಸ್ಥಾನ",
      re_rank: "ಮರು-ಶ್ರೇಣಿ",
      jump_to_tab: "ಟ್ಯಾಬ್‌ಗೆ ಹೋಗಿ",
      speak_verdict: "ತೀರ್ಪು ಕೇಳಿ",
      already_known: "ಈಗಾಗಲೇ ತಿಳಿದಿದೆ",
      got_it: "ಅರ್ಥವಾಯಿತು ✓",
      listen: "🔊 ಕೇಳಿ",
      tab_live: "ಲೈವ್",
      tab_vault: "ವಾಲ್ಟ್",
      tab_skills: "ಕೌಶಲ್ಯಗಳು",
      status_ready: "ಸಿದ್ಧ",
      voice_on: "ಧ್ವನಿ ಆನ್",
      voice_off: "ಧ್ವನಿ ಆಫ್",
      cmd_placeholder: "ಏನಾದರೂ ಕೇಳಿ — ಉದಾ. 'ಇದನ್ನು ವಿವರಿಸಿ', 'ಪುಟ ಸ್ವಚ್ಛಗೊಳಿಸಿ'",
      plan_btn: "ಯೋಜನೆ",
      vault_unlock: "ಅನ್‌ಲಾಕ್",
      vault_lock: "ಲಾಕ್",
      vault_fill: "ಫಾರ್ಮ್ ತುಂಬಿ",
      skill_record: "ಕೌಶಲ್ಯ ರೆಕಾರ್ಡ್",
      skill_stop_save: "ನಿಲ್ಲಿಸಿ ಮತ್ತು ಉಳಿಸಿ",
      skill_replay: "ಮರುಚಾಲಿಸಿ",
    },
    hi: {
      explain: "समझाएँ",
      speaking_stop: "बोल रहा है… (रोकें)",
      comfort_lens: "आरामदायक पठन",
      xray: "एक्स-रे",
      compare_tabs: "टैब तुलना",
      learn_first: "पहले सीखें",
      dry_run: "ड्राई-रन",
      min_read: "~{n} मिनट पठन",
      explained_page: "पेज समझाया गया",
      stopped: "रोका गया।",
      xray_summary: "एक्स-रे: {traps} जाल · {dark} डार्क पैटर्न · {memory} मेमोरी टकराव",
      speak_summary: "सारांश सुनें",
      dismiss_esc: "बंद करें (Esc)",
      locate_on_page: "पेज पर दिखाएँ",
      xray_clear: "एक्स-रे साफ़: 0 छिपे जाल मिले",
      prev: "पिछला",
      pause: "रोकें",
      resume: "जारी रखें",
      next: "अगला",
      stop_esc: "बंद करें (Esc)",
      beat_xy: "भाग {x}/{y}",
      best_overall: "सर्वश्रेष्ठ",
      runner_up: "उपविजेता",
      re_rank: "पुनः रैंक",
      jump_to_tab: "टैब पर जाएँ",
      speak_verdict: "निर्णय सुनें",
      already_known: "पहले से ज्ञात",
      got_it: "समझ गया ✓",
      listen: "🔊 सुनें",
      tab_live: "लाइव",
      tab_vault: "वॉल्ट",
      tab_skills: "कौशल",
      status_ready: "तैयार",
      voice_on: "आवाज़ चालू",
      voice_off: "आवाज़ बंद",
      cmd_placeholder: "कुछ भी कहें — जैसे 'इसे समझाएँ', 'पेज साफ़ करें'",
      plan_btn: "योजना",
      vault_unlock: "अनलॉक",
      vault_lock: "लॉक",
      vault_fill: "फ़ॉर्म भरें",
      skill_record: "कौशल रिकॉर्ड",
      skill_stop_save: "रोकें और सहेजें",
      skill_replay: "दोहराएँ",
    },
    ta: {
      explain: "விளக்கு",
      speaking_stop: "பேசுகிறது… (நிறுத்து)",
      comfort_lens: "எளிய வாசிப்பு",
      xray: "எக்ஸ்-ரே",
      compare_tabs: "தாவல்கள் ஒப்பிடு",
      learn_first: "முதலில் கற்க",
      dry_run: "முன்னோட்டம்",
      min_read: "~{n} நிமிட வாசிப்பு",
      explained_page: "பக்கம் விளக்கப்பட்டது",
      stopped: "நிறுத்தப்பட்டது.",
      xray_summary: "எக்ஸ்-ரே: {traps} பொறிகள் · {dark} இருள் வடிவம் · {memory} நினைவக முரண்",
      speak_summary: "சுருக்கம் கேள்",
      dismiss_esc: "மூடு (Esc)",
      locate_on_page: "பக்கத்தில் காட்டு",
      xray_clear: "எக்ஸ்-ரே தெளிவு: 0 மறைந்த பொறிகள்",
      prev: "முந்தைய",
      pause: "இடைநிறுத்து",
      resume: "தொடர்",
      next: "அடுத்தது",
      stop_esc: "நிறுத்து (Esc)",
      beat_xy: "படி {x}/{y}",
      best_overall: "சிறந்தது",
      runner_up: "இரண்டாம் இடம்",
      re_rank: "மீண்டும் வரிசை",
      jump_to_tab: "தாவலுக்குச் செல்",
      speak_verdict: "தீர்ப்பைக் கேள்",
      already_known: "ஏற்கனவே தெரியும்",
      got_it: "புரிந்தது ✓",
      listen: "🔊 கேள்",
      tab_live: "நேரலை",
      tab_vault: "பெட்டகம்",
      tab_skills: "திறன்கள்",
      status_ready: "தயார்",
      voice_on: "குரல் ஆன்",
      voice_off: "குரல் ஆஃப்",
      cmd_placeholder: "எதையும் கேளுங்கள் — எ.கா. 'இதை விளக்கு'",
      plan_btn: "திட்டம்",
      vault_unlock: "திற",
      vault_lock: "பூட்டு",
      vault_fill: "படிவம் நிரப்பு",
      skill_record: "பதிவு செய்",
      skill_stop_save: "நிறுத்தி சேமி",
      skill_replay: "மீண்டும் இயக்கு",
    },
    te: {
      explain: "వివరించు",
      speaking_stop: "మాట్లాడుతోంది… (ఆపు)",
      comfort_lens: "సులభ పఠనం",
      xray: "ఎక్స్-రే",
      compare_tabs: "ట్యాబ్‌లు పోల్చు",
      learn_first: "ముందు నేర్చుకో",
      dry_run: "డ్రై-రన్",
      min_read: "~{n} నిమిషాల చదువు",
      explained_page: "పేజీ వివరించబడింది",
      stopped: "ఆపబడింది.",
      xray_summary: "ఎక్స్-రే: {traps} ఉచ్చులు · {dark} డార్క్ ప్యాటర్న్ · {memory} మెమరీ విభేదం",
      speak_summary: "సారాంశం విను",
      dismiss_esc: "మూసివేయి (Esc)",
      locate_on_page: "పేజీలో చూపు",
      xray_clear: "ఎక్స్-రే క్లియర్: 0 దాచిన ఉచ్చులు",
      prev: "మునుపటి",
      pause: "ఆపు",
      resume: "కొనసాగించు",
      next: "తరువాత",
      stop_esc: "ఆపు (Esc)",
      beat_xy: "దశ {x}/{y}",
      best_overall: "ఉత్తమమైనది",
      runner_up: "రెండవ స్థానం",
      re_rank: "మళ్ళీ ర్యాంక్",
      jump_to_tab: "ట్యాబ్‌కు వెళ్ళు",
      speak_verdict: "తీర్పు విను",
      already_known: "ఇప్పటికే తెలుసు",
      got_it: "అర్థమైంది ✓",
      listen: "🔊 విను",
      tab_live: "లైవ్",
      tab_vault: "వాల్ట్",
      tab_skills: "నైపుణ్యాలు",
      status_ready: "సిద్ధం",
      voice_on: "వాయిస్ ఆన్",
      voice_off: "వాయిస్ ఆఫ్",
      cmd_placeholder: "ఏదైనా అడగండి — ఉదా. 'దీన్ని వివరించు'",
      plan_btn: "ప్లాన్",
      vault_unlock: "అన్‌లాక్",
      vault_lock: "లాక్",
      vault_fill: "ఫారమ్ నింపు",
      skill_record: "రికార్డ్ చేయి",
      skill_stop_save: "ఆపి సేవ్ చేయి",
      skill_replay: "మళ్ళీ నడుపు",
    },
    ml: {
      explain: "വിശദീകരിക്കുക",
      speaking_stop: "സംസാരിക്കുന്നു… (നിർത്തുക)",
      comfort_lens: "സുഖകരമായ വായന",
      xray: "എക്സ്-റേ",
      compare_tabs: "ടാബുകൾ താരതമ്യം",
      learn_first: "ആദ്യം പഠിക്കുക",
      dry_run: "ഡ്രൈ-റൺ",
      min_read: "~{n} മിനിറ്റ് വായന",
      explained_page: "പേജ് വിശദീകരിച്ചു",
      stopped: "നിർത്തി.",
      xray_summary: "എക്സ്-റേ: {traps} കെണികൾ · {dark} ഡാർക്ക് പാറ്റേൺ · {memory} മെമ്മറി വ്യത്യാസം",
      speak_summary: "സംഗ്രഹം കേൾക്കുക",
      dismiss_esc: "അടയ്ക്കുക (Esc)",
      locate_on_page: "പേജിൽ കാണിക്കുക",
      xray_clear: "എക്സ്-റേ ശുദ്ധം: 0 ഒളിഞ്ഞ കെണികൾ",
      prev: "മുമ്പത്തെ",
      pause: "താൽക്കാലികമായി നിർത്തുക",
      resume: "തുടരുക",
      next: "അടുത്തത്",
      stop_esc: "നിർത്തുക (Esc)",
      beat_xy: "ഘട്ടം {x}/{y}",
      best_overall: "ഏറ്റവും മികച്ചത്",
      runner_up: "രണ്ടാം സ്ഥാനം",
      re_rank: "വീണ്ടും റാങ്ക്",
      jump_to_tab: "ടാബിലേക്ക് പോകുക",
      speak_verdict: "വിധി കേൾക്കുക",
      already_known: "മുമ്പേ അറിയാം",
      got_it: "മനസ്സിലായി ✓",
      listen: "🔊 കേൾക്കുക",
      tab_live: "ലൈവ്",
      tab_vault: "വോൾട്ട്",
      tab_skills: "കഴിവുകൾ",
      status_ready: "തയ്യാർ",
      voice_on: "ശബ്ദം ഓൺ",
      voice_off: "ശബ്ദം ഓഫ്",
      cmd_placeholder: "എന്തും ചോദിക്കുക — ഉദാ. 'ഇത് വിശദീകരിക്കുക'",
      plan_btn: "പ്ലാൻ",
      vault_unlock: "തുറക്കുക",
      vault_lock: "പൂട്ടുക",
      vault_fill: "ഫോം പൂരിപ്പിക്കുക",
      skill_record: "റെക്കോർഡ്",
      skill_stop_save: "നിർത്തി സേവ്",
      skill_replay: "വീണ്ടും പ്രവർത്തിപ്പിക്കുക",
    },
    mr: {
      explain: "स्पष्ट करा",
      speaking_stop: "बोलत आहे… (थांबवा)",
      comfort_lens: "सोपे वाचन",
      xray: "एक्स-रे",
      compare_tabs: "टॅब तुलना",
      learn_first: "आधी शिका",
      dry_run: "ड्राय-रन",
      min_read: "~{n} मिनिटे वाचन",
      explained_page: "पान स्पष्ट केले",
      stopped: "थांबवले.",
      xray_summary: "एक्स-रे: {traps} सापळे · {dark} डार्क पॅटर्न · {memory} मेमरी तफावत",
      speak_summary: "सारांश ऐका",
      dismiss_esc: "बंद करा (Esc)",
      locate_on_page: "पानावर दाखवा",
      xray_clear: "एक्स-रे स्वच्छ: 0 लपलेले सापळे",
      prev: "मागील",
      pause: "थांबा",
      resume: "पुढे चालू",
      next: "पुढील",
      stop_esc: "थांबवा (Esc)",
      beat_xy: "टप्पा {x}/{y}",
      best_overall: "सर्वोत्तम",
      runner_up: "उपविजेता",
      re_rank: "पुन्हा क्रमवारी",
      jump_to_tab: "टॅबवर जा",
      speak_verdict: "निर्णय ऐका",
      already_known: "आधीच माहित आहे",
      got_it: "समजले ✓",
      listen: "🔊 ऐका",
      tab_live: "लाइव्ह",
      tab_vault: "व्हॉल्ट",
      tab_skills: "कौशल्ये",
      status_ready: "तयार",
      voice_on: "आवाज सुरू",
      voice_off: "आवाज बंद",
      cmd_placeholder: "काहीही विचारा — उदा. 'हे स्पष्ट करा'",
      plan_btn: "योजना",
      vault_unlock: "अनलॉक",
      vault_lock: "लॉक",
      vault_fill: "फॉर्म भरा",
      skill_record: "रेकॉर्ड करा",
      skill_stop_save: "थांबवा आणि जतन करा",
      skill_replay: "पुन्हा चालवा",
    },
    bn: {
      explain: "ব্যাখ্যা করুন",
      speaking_stop: "বলছে… (থামান)",
      comfort_lens: "সহজ পাঠ",
      xray: "এক্স-রে",
      compare_tabs: "ট্যাব তুলনা",
      learn_first: "আগে শিখুন",
      dry_run: "ড্রাই-রান",
      min_read: "~{n} মিনিট পড়া",
      explained_page: "পৃষ্ঠা ব্যাখ্যা করা হয়েছে",
      stopped: "থামানো হয়েছে।",
      xray_summary: "এক্স-রে: {traps} ফাঁদ · {dark} ডার্ক প্যাটার্ন · {memory} মেমরি দ্বন্দ্ব",
      speak_summary: "সারাংশ শুনুন",
      dismiss_esc: "বন্ধ করুন (Esc)",
      locate_on_page: "পৃষ্ঠায় দেখান",
      xray_clear: "এক্স-রে পরিষ্কার: 0 গোপন ফাঁদ",
      prev: "আগের",
      pause: "বিরতি",
      resume: "চালু করুন",
      next: "পরের",
      stop_esc: "থামান (Esc)",
      beat_xy: "ধাপ {x}/{y}",
      best_overall: "সেরা",
      runner_up: "দ্বিতীয়",
      re_rank: "পুনরায় র‍্যাঙ্ক",
      jump_to_tab: "ট্যাবে যান",
      speak_verdict: "রায় শুনুন",
      already_known: "আগেই জানা",
      got_it: "বুঝেছি ✓",
      listen: "🔊 শুনুন",
      tab_live: "লাইভ",
      tab_vault: "ভল্ট",
      tab_skills: "দক্ষতা",
      status_ready: "প্রস্তুত",
      voice_on: "ভয়েস চালু",
      voice_off: "ভয়েস বন্ধ",
      cmd_placeholder: "যেকোনো কিছু বলুন — যেমন 'এটি ব্যাখ্যা করুন'",
      plan_btn: "পরিকল্পনা",
      vault_unlock: "আনলক",
      vault_lock: "লক",
      vault_fill: "ফর্ম পূরণ করুন",
      skill_record: "রেকর্ড করুন",
      skill_stop_save: "থামান ও সংরক্ষণ",
      skill_replay: "আবার চালান",
    },
  };

  let currentLang = "en";
  const listeners = new Set();

  function normalizeLang(code) {
    const c = String(code || "en").trim().toLowerCase().split("-", 1)[0];
    return VALID_CODES.has(c) ? c : "en";
  }

  function getLang() {
    return currentLang;
  }

  function getMeta(code) {
    const norm = normalizeLang(code || currentLang);
    return LANGUAGES.find((l) => l.code === norm) || LANGUAGES[0];
  }

  function bcp47For(code) {
    return getMeta(code).bcp47;
  }

  function t(key, params = null) {
    const table = DICT[currentLang] || DICT.en;
    let str = table[key] !== undefined ? table[key] : (DICT.en[key] !== undefined ? DICT.en[key] : String(key));
    if (params && typeof params === "object") {
      for (const [k, v] of Object.entries(params)) {
        str = str.replaceAll(`{${k}}`, String(v));
      }
    }
    return str;
  }

  function notifyListeners() {
    for (const cb of listeners) {
      try { cb(currentLang); } catch (_e) { }
    }
  }

  function setLang(code) {
    const next = normalizeLang(code);
    currentLang = next;
    try {
      if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ webx_lang: next }).catch(() => { });
      }
    } catch (_e) { }
    notifyListeners();
    return next;
  }

  function onChange(cb) {
    if (typeof cb === "function") listeners.add(cb);
    return () => listeners.delete(cb);
  }

  try {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get("webx_lang", (st) => {
        if (st && st.webx_lang) {
          const next = normalizeLang(st.webx_lang);
          if (next !== currentLang) {
            currentLang = next;
            notifyListeners();
          }
        }
      });
      if (chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === "local" && changes.webx_lang) {
            const next = normalizeLang(changes.webx_lang.newValue);
            if (next !== currentLang) {
              currentLang = next;
              notifyListeners();
            }
          }
        });
      }
    }
  } catch (_e) { }

  root.__webxI18n = {
    LANGUAGES,
    DICT,
    normalizeLang,
    getLang,
    setLang,
    getMeta,
    bcp47For,
    t,
    onChange,
  };
})(typeof window !== "undefined" ? window : globalThis);
