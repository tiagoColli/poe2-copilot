CREATE INDEX "message_feedback_message_id_index" ON "message_feedback" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "model_calls_conversation_id_index" ON "model_calls" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "model_calls_message_id_index" ON "model_calls" USING btree ("message_id");