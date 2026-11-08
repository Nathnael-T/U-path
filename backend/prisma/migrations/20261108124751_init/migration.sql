BEGIN;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "app_role" AS ENUM ('student', 'admin', 'consultant');

-- CreateEnum
CREATE TYPE "practice_subject" AS ENUM ('reading-writing', 'math');

-- CreateEnum
CREATE TYPE "opportunity_publication_status" AS ENUM ('draft', 'published', 'archived');

-- CreateEnum
CREATE TYPE "opportunity_application_status" AS ENUM ('new', 'under_review', 'accepted', 'rejected');

-- CreateEnum
CREATE TYPE "consultation_request_status" AS ENUM ('new', 'under_review', 'completed');

-- CreateEnum
CREATE TYPE "opportunity_type" AS ENUM ('volunteering', 'internship');

-- CreateEnum
CREATE TYPE "opportunity_location_scope" AS ENUM ('ethiopia', 'international', 'remote');

-- CreateEnum
CREATE TYPE "opportunity_work_arrangement" AS ENUM ('remote', 'in_person', 'hybrid');

-- CreateEnum
CREATE TYPE "opportunity_compensation_type" AS ENUM ('paid', 'voluntary_unpaid', 'expenses_stipend');

-- CreateEnum
CREATE TYPE "opportunity_field_of_interest" AS ENUM ('technology', 'education', 'environment_community', 'business_entrepreneurship', 'health_science', 'other');

-- CreateEnum
CREATE TYPE "editorial_content_status" AS ENUM ('draft', 'published', 'archived');

-- CreateEnum
CREATE TYPE "consultant_application_status" AS ENUM ('pending', 'approved', 'rejected');

-- CreateEnum
CREATE TYPE "consultant_invitation_status" AS ENUM ('preparing', 'sent', 'accepted', 'expired', 'failed');

-- CreateEnum
CREATE TYPE "consultation_session_status" AS ENUM ('scheduled', 'completed', 'cancelled', 'rescheduled', 'awaiting_consultant', 'awaiting_student', 'declined');

-- CreateTable
CREATE TABLE "profiles" (
    "id" UUID NOT NULL,
    "display_name" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_roles" (
    "user_id" UUID NOT NULL,
    "role" "app_role" NOT NULL DEFAULT 'student',

    CONSTRAINT "user_roles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "app_users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "normalized_email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email_verified_at" TIMESTAMPTZ(6),
    "disabled_at" TIMESTAMPTZ(6),

    CONSTRAINT "app_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "last_activity_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practice_question_keys" (
    "question_id" TEXT NOT NULL,
    "subject" "practice_subject" NOT NULL,
    "correct_option" TEXT NOT NULL,
    "explanation_by_locale" JSONB NOT NULL DEFAULT '{}'::jsonb,

    CONSTRAINT "practice_question_keys_pkey" PRIMARY KEY ("question_id")
);

-- CreateTable
CREATE TABLE "practice_attempts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "subject" "practice_subject" NOT NULL,
    "question_count" INTEGER NOT NULL DEFAULT 10,
    "answered_count" INTEGER NOT NULL,
    "correct_count" INTEGER NOT NULL,
    "completed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "practice_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "title" TEXT NOT NULL,
    "organization" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "eligibility" TEXT NOT NULL,
    "deadline" DATE,
    "official_url" TEXT NOT NULL,
    "publication_status" "opportunity_publication_status" NOT NULL DEFAULT 'draft',
    "application_questions" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "opportunity_type" "opportunity_type",
    "location_scope" "opportunity_location_scope",
    "location_details" TEXT,
    "work_arrangement" "opportunity_work_arrangement",
    "compensation_type" "opportunity_compensation_type",
    "field_of_interest" "opportunity_field_of_interest",

    CONSTRAINT "opportunities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "opportunity_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "grade_level" TEXT NOT NULL,
    "motivation" TEXT NOT NULL,
    "relevant_experience" TEXT,
    "skills" TEXT,
    "achievements" TEXT,
    "availability" TEXT NOT NULL,
    "responses" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "status" "opportunity_application_status" NOT NULL DEFAULT 'new',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_email" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "grade_level" TEXT NOT NULL,
    "intended_term" TEXT NOT NULL,
    "target_countries" TEXT NOT NULL,
    "background" TEXT NOT NULL,
    "questions" TEXT NOT NULL,
    "preferred_contact_method" TEXT NOT NULL,
    "status" "consultation_request_status" NOT NULL DEFAULT 'new',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "workflow_status" TEXT NOT NULL DEFAULT 'legacy',
    "contact_detail" TEXT,

    CONSTRAINT "consultation_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opportunity_bookmarks" (
    "user_id" UUID NOT NULL,
    "opportunity_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "opportunity_bookmarks_pkey" PRIMARY KEY ("user_id","opportunity_id")
);

-- CreateTable
CREATE TABLE "essay_examples" (
    "id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "content_by_locale" JSONB NOT NULL,
    "status" "editorial_content_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "essay_examples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practice_question_content" (
    "question_id" TEXT NOT NULL,
    "subject" "practice_subject" NOT NULL,
    "category_by_locale" JSONB NOT NULL,
    "question_by_locale" JSONB NOT NULL,
    "choices_by_locale" JSONB NOT NULL,
    "status" "editorial_content_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "practice_question_content_pkey" PRIMARY KEY ("question_id")
);

-- CreateTable
CREATE TABLE "consultant_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "applicant_user_id" UUID,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "normalized_email" TEXT NOT NULL,
    "phone_number" TEXT NOT NULL,
    "grade" TEXT NOT NULL,
    "personal_essay" TEXT NOT NULL,
    "status" "consultant_application_status" NOT NULL DEFAULT 'pending',
    "public_rejection_reason" TEXT,
    "admin_notes" TEXT,
    "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(6),
    "reviewed_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "age" SMALLINT,
    "preferred_schedule" JSONB,

    CONSTRAINT "consultant_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultant_application_rate_limits" (
    "fingerprint" TEXT NOT NULL,
    "window_started_at" TIMESTAMPTZ(6) NOT NULL,
    "request_count" INTEGER NOT NULL,

    CONSTRAINT "consultant_application_rate_limits_pkey" PRIMARY KEY ("fingerprint")
);

-- CreateTable
CREATE TABLE "consultant_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "application_id" UUID NOT NULL,
    "normalized_email" TEXT NOT NULL,
    "status" "consultant_invitation_status" NOT NULL DEFAULT 'preparing',
    "invited_user_id" UUID,
    "invited_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL DEFAULT (now() + interval '1 hour'),
    "accepted_at" TIMESTAMPTZ(6),
    "token_hash" TEXT NOT NULL,

    CONSTRAINT "consultant_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "consultation_request_id" UUID NOT NULL,
    "assigned_consultant_id" UUID NOT NULL,
    "rescheduled_from" UUID,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "time_zone" TEXT NOT NULL,
    "meeting_url" TEXT,
    "location" TEXT,
    "status" "consultation_session_status" NOT NULL DEFAULT 'scheduled',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_at" TIMESTAMPTZ(6) DEFAULT CURRENT_TIMESTAMP,
    "consultant_responded_at" TIMESTAMPTZ(6),

    CONSTRAINT "consultation_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_session_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "actor_user_id" UUID,
    "event_type" TEXT NOT NULL,
    "previous_status" "consultation_session_status",
    "new_status" "consultation_session_status" NOT NULL,
    "related_session_id" UUID,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultation_session_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "sender_user_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultation_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_subjects" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultation_subjects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultant_profiles" (
    "user_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone_number" TEXT NOT NULL,
    "age" SMALLINT,
    "schedule_revision" BIGINT NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultant_profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "consultant_subjects" (
    "consultant_id" UUID NOT NULL,
    "subject_id" TEXT NOT NULL,
    "assigned_by" UUID,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultant_subjects_pkey" PRIMARY KEY ("consultant_id","subject_id")
);

-- CreateTable
CREATE TABLE "consultant_working_hours" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "consultant_id" UUID NOT NULL,
    "iso_weekday" SMALLINT NOT NULL,
    "starts_local" TIME(6) NOT NULL,
    "ends_local" TIME(6) NOT NULL,
    "time_zone" TEXT NOT NULL,

    CONSTRAINT "consultant_working_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultant_schedule_change_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "consultant_id" UUID NOT NULL,
    "proposed_schedule" JSONB NOT NULL,
    "base_schedule_revision" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "rejection_reason" TEXT,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_by" UUID,
    "reviewed_at" TIMESTAMPTZ(6),

    CONSTRAINT "consultant_schedule_change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultant_schedule_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "consultant_id" UUID NOT NULL,
    "request_id" UUID,
    "actor_user_id" UUID,
    "action" TEXT NOT NULL,
    "previous_schedule" JSONB NOT NULL,
    "next_schedule" JSONB NOT NULL,
    "reason" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultant_schedule_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_booking_settings" (
    "singleton" BOOLEAN NOT NULL DEFAULT true,
    "booking_window_days" INTEGER NOT NULL DEFAULT 30,
    "minimum_notice" interval NOT NULL DEFAULT interval '12 hours',
    "break_minutes" INTEGER NOT NULL DEFAULT 15,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "consultation_booking_settings_pkey" PRIMARY KEY ("singleton")
);

-- CreateTable
CREATE TABLE "consultation_request_subjects" (
    "request_id" UUID NOT NULL,
    "subject_id" TEXT NOT NULL,

    CONSTRAINT "consultation_request_subjects_pkey" PRIMARY KEY ("request_id","subject_id")
);

-- CreateTable
CREATE TABLE "consultation_schedule_conflicts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "consultant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "schedule_change_request_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'needs_replacement',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),

    CONSTRAINT "consultation_schedule_conflicts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "in_app_notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "recipient_user_id" UUID NOT NULL,
    "event_key" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "request_id" UUID,
    "session_id" UUID,
    "payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(6),

    CONSTRAINT "in_app_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_cancellation_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "session_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),

    CONSTRAINT "consultation_cancellation_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultant_application_subjects" (
    "application_id" UUID NOT NULL,
    "subject_id" TEXT NOT NULL,

    CONSTRAINT "consultant_application_subjects_pkey" PRIMARY KEY ("application_id","subject_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_users_normalized_email_key" ON "app_users"("normalized_email");

-- CreateIndex
CREATE UNIQUE INDEX "auth_sessions_token_hash_key" ON "auth_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "auth_sessions_user_expiry_idx" ON "auth_sessions"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "auth_sessions_expiry_idx" ON "auth_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "opportunity_applications_opportunity_id_user_id_key" ON "opportunity_applications"("opportunity_id", "user_id");

-- CreateIndex
CREATE INDEX "opportunity_bookmarks_user_created_at_idx" ON "opportunity_bookmarks"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "opportunity_bookmarks_opportunity_id_idx" ON "opportunity_bookmarks"("opportunity_id");

-- CreateIndex
CREATE INDEX "consultant_applications_status_submitted_idx" ON "consultant_applications"("status", "submitted_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "consultant_invitations_token_hash_key" ON "consultant_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "consultant_invitations_application_created_idx" ON "consultant_invitations"("application_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "consultation_sessions_rescheduled_from_key" ON "consultation_sessions"("rescheduled_from");

-- CreateIndex
CREATE INDEX "consultation_sessions_request_idx" ON "consultation_sessions"("consultation_request_id", "starts_at");

-- CreateIndex
CREATE INDEX "consultation_sessions_workflow_idx" ON "consultation_sessions"("assigned_consultant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "consultation_session_events_session_idx" ON "consultation_session_events"("session_id", "occurred_at");

-- CreateIndex
CREATE INDEX "consultation_messages_session_created_idx" ON "consultation_messages"("session_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consultant_profiles_application_id_key" ON "consultant_profiles"("application_id");

-- CreateIndex
CREATE INDEX "consultant_working_hours_owner_idx" ON "consultant_working_hours"("consultant_id", "iso_weekday", "starts_local");

-- CreateIndex
CREATE UNIQUE INDEX "consultant_working_hours_consultant_id_iso_weekday_starts_local" ON "consultant_working_hours"("consultant_id", "iso_weekday", "starts_local", "ends_local");

-- CreateIndex
CREATE INDEX "consultant_schedule_requests_review_idx" ON "consultant_schedule_change_requests"("status", "requested_at");

-- CreateIndex
CREATE INDEX "consultation_schedule_conflicts_queue_idx" ON "consultation_schedule_conflicts"("consultant_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "consultation_schedule_conflicts_session_id_schedule_change_requ" ON "consultation_schedule_conflicts"("session_id", "schedule_change_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "in_app_notifications_event_key_key" ON "in_app_notifications"("event_key");

-- CreateIndex
CREATE INDEX "in_app_notifications_request_idx" ON "in_app_notifications"("request_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "practice_attempts" ADD CONSTRAINT "practice_attempts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_opportunity_id_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_applications" ADD CONSTRAINT "opportunity_applications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_requests" ADD CONSTRAINT "consultation_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_bookmarks" ADD CONSTRAINT "opportunity_bookmarks_opportunity_id_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "opportunity_bookmarks" ADD CONSTRAINT "opportunity_bookmarks_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "essay_examples" ADD CONSTRAINT "essay_examples_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "essay_examples" ADD CONSTRAINT "essay_examples_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "practice_question_content" ADD CONSTRAINT "practice_question_content_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "practice_question_content" ADD CONSTRAINT "practice_question_content_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "practice_question_content" ADD CONSTRAINT "practice_question_content_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "practice_question_keys"("question_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultant_applications" ADD CONSTRAINT "consultant_applications_applicant_user_id_fkey" FOREIGN KEY ("applicant_user_id") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_applications" ADD CONSTRAINT "consultant_applications_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_invitations" ADD CONSTRAINT "consultant_invitations_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "consultant_applications"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_invitations" ADD CONSTRAINT "consultant_invitations_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_sessions" ADD CONSTRAINT "consultation_sessions_consultation_request_id_fkey" FOREIGN KEY ("consultation_request_id") REFERENCES "consultation_requests"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_sessions" ADD CONSTRAINT "consultation_sessions_assigned_consultant_id_fkey" FOREIGN KEY ("assigned_consultant_id") REFERENCES "consultant_profiles"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_sessions" ADD CONSTRAINT "consultation_sessions_rescheduled_from_fkey" FOREIGN KEY ("rescheduled_from") REFERENCES "consultation_sessions"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_session_events" ADD CONSTRAINT "consultation_session_events_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "consultation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_session_events" ADD CONSTRAINT "consultation_session_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_session_events" ADD CONSTRAINT "consultation_session_events_related_session_id_fkey" FOREIGN KEY ("related_session_id") REFERENCES "consultation_sessions"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_messages" ADD CONSTRAINT "consultation_messages_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "consultation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_messages" ADD CONSTRAINT "consultation_messages_sender_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_profiles" ADD CONSTRAINT "consultant_profiles_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "consultant_applications"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_profiles" ADD CONSTRAINT "consultant_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_subjects" ADD CONSTRAINT "consultant_subjects_consultant_id_fkey" FOREIGN KEY ("consultant_id") REFERENCES "consultant_profiles"("user_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_subjects" ADD CONSTRAINT "consultant_subjects_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "consultation_subjects"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_subjects" ADD CONSTRAINT "consultant_subjects_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_working_hours" ADD CONSTRAINT "consultant_working_hours_consultant_id_fkey" FOREIGN KEY ("consultant_id") REFERENCES "consultant_profiles"("user_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_schedule_change_requests" ADD CONSTRAINT "consultant_schedule_change_requests_consultant_id_fkey" FOREIGN KEY ("consultant_id") REFERENCES "consultant_profiles"("user_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_schedule_change_requests" ADD CONSTRAINT "consultant_schedule_change_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_schedule_history" ADD CONSTRAINT "consultant_schedule_history_consultant_id_fkey" FOREIGN KEY ("consultant_id") REFERENCES "consultant_profiles"("user_id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_schedule_history" ADD CONSTRAINT "consultant_schedule_history_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "consultant_schedule_change_requests"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_schedule_history" ADD CONSTRAINT "consultant_schedule_history_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_request_subjects" ADD CONSTRAINT "consultation_request_subjects_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "consultation_requests"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_request_subjects" ADD CONSTRAINT "consultation_request_subjects_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "consultation_subjects"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_schedule_conflicts" ADD CONSTRAINT "consultation_schedule_conflicts_consultant_id_fkey" FOREIGN KEY ("consultant_id") REFERENCES "consultant_profiles"("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_schedule_conflicts" ADD CONSTRAINT "consultation_schedule_conflicts_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "consultation_sessions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_schedule_conflicts" ADD CONSTRAINT "consultation_schedule_conflicts_schedule_change_request_id_fkey" FOREIGN KEY ("schedule_change_request_id") REFERENCES "consultant_schedule_change_requests"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "app_users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "consultation_requests"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "in_app_notifications" ADD CONSTRAINT "in_app_notifications_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "consultation_sessions"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_cancellation_requests" ADD CONSTRAINT "consultation_cancellation_requests_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "consultation_sessions"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_cancellation_requests" ADD CONSTRAINT "consultation_cancellation_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "app_users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultation_cancellation_requests" ADD CONSTRAINT "consultation_cancellation_requests_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "app_users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_application_subjects" ADD CONSTRAINT "consultant_application_subjects_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "consultant_applications"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "consultant_application_subjects" ADD CONSTRAINT "consultant_application_subjects_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "consultation_subjects"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

COMMIT;
