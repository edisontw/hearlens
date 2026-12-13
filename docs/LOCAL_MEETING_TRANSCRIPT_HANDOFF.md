# Local meeting transcript handoff

This candidate adds an explicit opt-in meeting mode on top of the existing Edison local ASR provider. It does not change the default Gemini provider or the public entry point.

## Try the candidate

1. Select **Edison 本機 ASR** under speech recognition source.
2. Enable **本機會議逐字稿模式** and allow the page reload.
3. Start listening. Confirmed segments remain in this tab's memory, independently of the short rolling caption display; the existing Edison overlap de-duplication and segment order are preserved.
4. Stop listening. The Edison provider finalizes its current segment and drains submitted segments before the export control becomes available.
5. Choose **匯出完整逐字稿** for a UTF-8 text file with relative segment timestamps. A failed session can still export confirmed captions, with an incomplete marker.
6. Before starting another session, export the transcript or choose **另開新會議** and confirm that the in-memory transcript should be cleared.

HearLens does not autosave transcript text or record audio for this feature. Audio submitted to Edison remains subject to the existing local service task-retention policy. Export is an explicit user action. Speaker identities are not inferred.

## Acceptance still needed

- Verify continuous meeting use with an owner-operated microphone and a legally recorded, consented reference transcript before making any speech-quality or CER/WER claim.
- Define and validate a MeetingFlow import contract, including how transcript segments and timestamps map to a MeetingFlow task. No import path is implemented here.
- Run coordinated GPU inference/resource acceptance only after the owner selects a model and a time window. This candidate is not GPU validation.

The synthetic tests cover transcript formatting and UI gating; they do not exercise a real browser, microphone, Edison service, or speech model.
