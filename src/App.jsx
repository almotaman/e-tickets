import React, { useEffect, useState } from 'react';
import { FileCheck2, Globe, Sparkles } from 'lucide-react';
import LanguageSelector from './components/LanguageSelector';
import DiagnosticFlow from './components/DiagnosticFlow';
import FinalProposal from './components/FinalProposal';
import CitationsModal from './components/CitationsModal';
import { interpolate, translations } from './data/translations';

const TOTAL_DIAGNOSTIC_STEPS = 5;

export default function App() {
  const [lang, setLang] = useState(null); // null = Screen 0 (Language Selector)
  const [screen, setScreen] = useState('diagnostic'); // 'diagnostic' | 'proposal'
  const [stepIndex, setStepIndex] = useState(0); // 0..4
  const [answers, setAnswers] = useState({
    crowd: null,
    gates: null,
    leadTime: null,
    data: null,
  });
  const [citationsOpen, setCitationsOpen] = useState(false);

  const activeLang = lang || 'en';
  const copy = translations[activeLang];
  const isRtl = activeLang === 'ar';

  useEffect(() => {
    if (!lang) {
      document.documentElement.dir = 'ltr';
      document.documentElement.lang = 'en';
      return;
    }
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);

  const handleSelectLanguage = (selectedLang) => {
    setLang(selectedLang);
  };

  const handleToggleLanguage = () => {
    setLang((prev) => (prev === 'ar' ? 'en' : 'ar'));
  };

  const handleSelectAnswer = (key, value) => {
    setAnswers((prev) => ({ ...prev, [key]: value }));
  };

  const handleNext = () => {
    if (stepIndex < TOTAL_DIAGNOSTIC_STEPS - 1) {
      setStepIndex((prev) => prev + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setScreen('proposal');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleBack = () => {
    if (screen === 'proposal') {
      setScreen('diagnostic');
      setStepIndex(TOTAL_DIAGNOSTIC_STEPS - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (stepIndex > 0) {
      setStepIndex((prev) => prev - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      setLang(null);
    }
  };

  const handleRestart = () => {
    setAnswers({ crowd: null, gates: null, leadTime: null, data: null });
    setStepIndex(0);
    setScreen('diagnostic');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!lang) {
    return <LanguageSelector onSelect={handleSelectLanguage} />;
  }

  const progressPercent =
    screen === 'proposal'
      ? 100
      : Math.round(((stepIndex + 1) / TOTAL_DIAGNOSTIC_STEPS) * 100);

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className={`min-h-screen bg-[#0A0A0F] text-slate-100 flex flex-col ${
        isRtl ? 'font-arabic' : 'font-sans'
      }`}
    >
      {/* Persistent Top Bar */}
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#0A0A0F]/90 backdrop-blur-md">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="truncate">
              <div className="text-sm font-bold text-white truncate">{copy.brand.name}</div>
              <div className="text-[11px] text-slate-400 truncate">{copy.brand.sub}</div>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="hidden sm:inline-block text-xs font-medium text-slate-400 tabular-nums">
              {screen === 'proposal'
                ? copy.nav.proposal
                : interpolate(copy.nav.stepOf, {
                    current: stepIndex + 1,
                    total: TOTAL_DIAGNOSTIC_STEPS,
                  })}
            </span>

            <button
              type="button"
              onClick={() => setCitationsOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors"
            >
              <FileCheck2 className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden md:inline">{copy.nav.citations}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleLanguage}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-300 transition-colors"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{copy.nav.switchLang}</span>
            </button>
          </div>
        </div>

        {/* Clean Progress Bar */}
        <div className="h-0.5 w-full bg-white/5">
          <div
            className="h-full bg-amber-500 transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {screen === 'diagnostic' ? (
          <DiagnosticFlow
            stepIndex={stepIndex}
            answers={answers}
            onSelectAnswer={handleSelectAnswer}
            onNext={handleNext}
            onBack={handleBack}
            copy={copy}
            lang={activeLang}
          />
        ) : (
          <FinalProposal
            answers={answers}
            onBack={handleBack}
            onRestart={handleRestart}
            onOpenCitations={() => setCitationsOpen(true)}
            copy={copy}
            lang={activeLang}
          />
        )}
      </main>

      <CitationsModal
        isOpen={citationsOpen}
        onClose={() => setCitationsOpen(false)}
        copy={copy.citationsModal}
        lang={activeLang}
      />
    </div>
  );
}
