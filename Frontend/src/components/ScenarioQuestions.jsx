import AIQualityHUD from './AIQualityHUD';

export default function ScenarioQuestions({ assignment, onChange }) {
    const { ready, error, retry, questions, answers } = assignment;
    if (error) return (
        <div role="alert" className="rounded-lg border border-amber-500/40 p-4 text-sm text-amber-200">
            Could not load your scenarios. Your answers are still here.
            <button type="button" onClick={retry} className="ml-2 font-semibold underline">Retry scenarios</button>
        </div>
    );
    if (!ready) return <p role="status" className="text-sm text-cyan-300">Loading your scenarios…</p>;
    if (!questions.length) return null;
    return (
        <fieldset className="min-w-0 space-y-5">
            <legend className="font-semibold text-cyan-300">Roleplay scenarios</legend>
            {questions.map(({ id, prompt }, index) => (
                <div key={id}>
                    <label htmlFor={'scenario-' + index} className="block text-slate-300 text-sm font-medium mb-1 break-words">
                        {prompt}
                    </label>
                    <textarea
                        id={'scenario-' + index} name={'scenarioAnswers.' + id}
                        required rows={4} maxLength={4000} value={answers[id]}
                        onChange={event => {
                            const value = event.target.value;
                            event.target.setCustomValidity(value && !value.trim() ? 'Write an answer in your own words.' : '');
                            onChange({ ...answers, [id]: value });
                        }}
                        className="w-full bg-slate-900 border border-slate-700 rounded-lg p-3 text-slate-100 text-sm focus:border-cyan-500 focus:outline-none"
                    />
                    <AIQualityHUD inputText={answers[id]} />
                </div>
            ))}
        </fieldset>
    );
}
