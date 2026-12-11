import { sequelize } from './connection.js';
import '../models/index.js';
import { DataTypes, QueryTypes } from 'sequelize';
import { up } from './migrations/001-phase2.js';
import { up as createAuthSessions } from './migrations/002-auth-sessions.js';
import { up as createDomainAccountFoundation } from './migrations/003-domain-account-foundation.js';
import { up as createAdmissionSchema } from './migrations/004-admission-schema.js';
import { up as addDocumentReviewer } from './migrations/005-document-reviewer.js';
import { up as addAdmissionWizardFields } from './migrations/006-admission-wizard-fields.js';
import { up as addAdmissionRequirementsAndPaymentReview } from './migrations/007-admission-requirements-and-payment-review.js';
import { up as addManualAdmissions } from './migrations/008-manual-admissions.js';
import { up as addManualDocumentAudit } from './migrations/009-manual-document-audit.js';
import { up as addDatabaseTestRegistry } from './migrations/010-database-test-registry.js';
import { up as addAdmissionAccounts } from './migrations/011-admission-accounts.js';
import { up as addAdmissionApplicationOwnership } from './migrations/012-admission-application-ownership.js';
import { up as createAcademicUnits } from './migrations/013-academic-units.js';
import { up as addDepartmentAcademicUnit } from './migrations/014-department-academic-unit.js';
import { up as createDegreeTypes } from './migrations/015-degree-types.js';
import { up as addDegreeType } from './migrations/016-degree-degree-type.js';
import { up as createAcademicYears } from './migrations/017-academic-years.js';
import { up as createSemesters } from './migrations/018-semesters.js';
import { up as createAcademicCalendarEvents } from './migrations/019-academic-calendar-events.js';
import { up as createCourseCatalogue } from './migrations/020-course-catalogue.js';
import { up as addCourseCatalogueIndexes } from './migrations/021-course-catalogue-indexes.js';
import { up as createCurriculumManagement } from './migrations/022-curriculum-management.js';
import { up as createGradingAndPolicies } from './migrations/023-grading-and-academic-policies.js';
import { up as createProgrammeRequirements } from './migrations/024-programme-requirements.js';
import { up as addProgramAdmissionPathway } from './migrations/025-program-admission-pathway.js';
import { up as createAdmissionSelectionAndEnrollment } from './migrations/026-admission-selection-and-enrollment.js';
import { up as enforceDirectAdmissionOnly } from './migrations/027-direct-admission-only.js';
import { up as createDirectAdmissionLifecycle } from './migrations/028-direct-admission-lifecycle.js';
import { up as createAdmissionNotifications } from './migrations/029-admission-notifications.js';
import { up as addEnrollmentRejectionFields } from './migrations/030-enrollment-rejection.js';
import { up as completeAcademicFoundation } from './migrations/031-academic-foundation-completion.js';
import { up as createManualApplicantActivation } from './migrations/032-manual-applicant-activation.js';
import { up as createAcademicStructureFoundation } from './migrations/033-academic-structure-foundation.js';
import { up as createCourseStructureAndTerms } from './migrations/034-course-structure-and-terms.js';
import { up as createOfferingsCohortsPathways } from './migrations/035-offerings-cohorts-pathways.js';
import { up as seedHecReferenceData } from './migrations/036-hec-reference-data.js';
import { up as createAdmissionApplicantIntake } from './migrations/037-admission-applicant-intake.js';
import { up as createAdmissionSeatsWaitlist } from './migrations/038-admission-seats-waitlist.js';
import { up as createAdmissionFeesCore } from './migrations/039-admission-fees-core.js';
import { up as createAdmissionScholarships } from './migrations/040-admission-scholarships.js';
import { up as createAdmissionRefundsDeferralsTransfersLetters } from './migrations/041-admission-refunds-deferrals-transfers-letters.js';
import { up as createStudentIdAndAdmissionRecords } from './migrations/042-student-id-and-admission-records.js';
import { up as seedAdmissionReferenceData } from './migrations/043-admission-reference-data.js';
import { up as createStudentCourseRegistrationAndProgression } from './migrations/044-student-course-registration-and-progression.js';
import { up as alignAdmissionPolicy } from './migrations/045-admission-policy-alignment.js';
import { up as createAdmissionFineLedger } from './migrations/046-admission-fine-ledger.js';
import { up as createAdmissionEmailOutbox } from './migrations/047-admission-email-outbox.js';
import { up as addStudentUniversityEmail } from './migrations/048-student-university-email.js';
import { up as createAdmissionAcademicHandover } from './migrations/049-admission-academic-handover.js';
import { up as completeAcademicStructure } from './migrations/050-academic-structure-completion.js';
import { up as completeCurriculumCourseManagement } from './migrations/051-curriculum-course-management-completion.js';
import { up as createStudentAcademicManagement } from './migrations/052-student-academic-management.js';
import { up as addStudentAcademicSchedule } from './migrations/053-student-academic-schedule.js';
import { up as addAdmissionScholarshipTypes } from './migrations/118-admission-scholarship-types.js';
import { up as addAccessControlApi } from './migrations/119-access-control-api.js';
import { up as createAcademicScheduling } from './migrations/120-academic-scheduling.js';
import { up as createAccessControlGroups } from './migrations/121-access-control-groups.js';
import { up as ensureUniqueAccessGroupNames } from './migrations/122-access-group-name-unique.js';
import { up as createAdminModuleWorkspaces } from './migrations/123-admin-module-workspaces.js';
import { up as addAcademicOrgDisplayFields } from './migrations/124-academic-org-display-fields.js';
import { up as addProgrammeMasterFields } from './migrations/125-programme-master-fields.js';
import { up as createConcurrencyFoundation } from './migrations/137-concurrency-foundation.js';
import { up as createContentPosts } from './migrations/138-content-posts.js';
import { up as academicBackboneIntegrity } from './migrations/139-academic-backbone-integrity.js';
import { up as addProfileCourseGradingContracts } from './migrations/140-profile-course-grading-contracts.js';
import { up as createStudentSisFoundation } from './migrations/141-student-sis-relational-foundation.js';
import { up as addStudentRollNumberFormats } from './migrations/142-student-id-roll-number-formats.js';
import { up as allowNullPreviousStudentStatus } from './migrations/143-student-status-history-nullable-previous.js';
import { up as createLibrary } from './migrations/180-library.js';
import { up as addLibraryUnpaidFineThreshold } from './migrations/181-library-unpaid-fine-threshold.js';
import { up as createStudentFinanceCore } from './migrations/200-student-finance-core.js';
import { up as createFinanceRolesPermissions } from './migrations/201-finance-roles-permissions.js';
import { up as createCourseRegistrationAndAttendance } from './migrations/220-course-registration-and-attendance.js';
import { up as addScholarshipPublicationVisibility } from './migrations/221-scholarship-publication-visibility.js';
import { up as addProgramPublicationVisibility } from './migrations/222-program-publication-visibility.js';
import { up as createCampusFacilities } from './migrations/240-campus-facilities.js';
import { up as createHostel } from './migrations/241-hostel.js';
import { up as createTransport } from './migrations/242-transport.js';
import { up as createOperationsRoles } from './migrations/243-operations-roles.js';
import { up as createTransportSubscriptionRequests } from './migrations/244-transport-subscription-requests.js';
import { up as createAttendanceMarking } from './migrations/300-attendance-marking.js';
import { up as createAssessmentSchemes } from './migrations/301-assessment-schemes.js';
import { up as createExaminationScheduling } from './migrations/320-examination-scheduling.js';
import { up as createResultsAndStanding } from './migrations/321-results-and-standing.js';
import { up as createTranscriptsGraduation } from './migrations/322-transcripts-graduation.js';
import { up as createExamControllerRole } from './migrations/323-exam-controller-role.js';
import { up as createAdmissionProgramAdvertisements } from './migrations/324-admission-program-advertisements.js';
import { up as createAcademicSidebarAndCatalog } from './migrations/325-academic-sidebar-and-catalog.js';
import { up as createAcademicStructureWorkflows } from './migrations/326-academic-structure-workflows.js';
import { up as createCalendarTeachingOperations } from './migrations/327-calendar-teaching-operations.js';
import { up as createAssessmentResultsDegreeAudit } from './migrations/328-assessment-results-degree-audit.js';
import { up as createAcademicDashboardAggregates } from './migrations/329-academic-dashboard-aggregates.js';
import { up as createProgramDegreeLevelRules } from './migrations/330-program-degree-level-rules.js';
import { up as createDegreeLevels } from './migrations/331-degree-levels.js';
import { up as createCourseCatalog } from './migrations/332-course-catalog.js';
import { up as createCoursePrerequisites } from './migrations/333-course-prerequisites.js';
import { up as createCurricula } from './migrations/334-curricula.js';
import { up as createAcademicYearsApi } from './migrations/335-academic-years.js';
import { up as createTermsApi } from './migrations/336-terms.js';
import { up as createBatches } from './migrations/337-batches.js';
import { up as createRegistrationWindows } from './migrations/338-registration-windows.js';
import { up as createAddDropAdvisors } from './migrations/339-add-drop-advisors.js';
import { up as createCourseOfferingWorkflows } from './migrations/340-course-offering-workflows.js';
import { up as createAcademicSectionWorkflows } from './migrations/341-academic-section-workflows.js';
import { up as createAcademicTimetableWorkflows } from './migrations/342-academic-timetable-workflows.js';
import { up as createGradingSchemeManagement } from './migrations/343-grading-scheme-management.js';
import { up as createAcademicCatalogPages } from './migrations/344-academic-catalog-pages.js';
import { up as createCanonicalCurriculumLifecycle } from './migrations/345-curriculum-canonical-lifecycle.js';
import { up as addProgramMinimumGraduationCgpa } from './migrations/346-program-minimum-graduation-cgpa.js';
import { up as addCloPloMapping } from './migrations/347-clo-plo-mapping.js';
import { up as addAssessmentResultAccountability } from './migrations/348-assessment-result-accountability.js';
import { up as createConvocation } from './migrations/349-convocation.js';
import { up as createAdmissionSetupCyclesSeatsQuotas } from './migrations/350-admission-setup-cycles-seats-quotas.js';
import { up as createAdmissionEligibilityAndMeritFormulas } from './migrations/351-admission-eligibility-and-merit-formulas.js';
import { up as createAdmissionApplicantsAndApplications } from './migrations/352-admission-applicants-and-applications.js';
import { up as createAdmissionDocumentScrutiny } from './migrations/353-admission-document-scrutiny.js';
import { up as createAdmissionLeads } from './migrations/354-admission-leads.js';
import { up as createAdmissionTestSessionsAllocation } from './migrations/355-admission-test-sessions-allocation.js';
import { up as createAdmissionTestMarksVerification } from './migrations/356-admission-test-marks-verification.js';
import { up as createAdmissionInterviews } from './migrations/357-admission-interviews.js';
import { up as createAdmissionMeritRuns } from './migrations/358-admission-merit-runs.js';
import { up as createAdmissionOffers } from './migrations/359-admission-offers.js';
import { up as createAdmissionSeatLedgerWaitlistLetters } from './migrations/360-admission-seat-ledger-waitlist-letters.js';
import { up as createAdmissionPaymentPurposeReconciliation } from './migrations/361-admission-payment-purpose-reconciliation.js';
import { up as createAdmissionEnrollmentFeeEntitlements } from './migrations/362-admission-enrollment-fee-entitlements.js';
import { up as createAdmissionEnrollmentProvisioning } from './migrations/363-admission-enrollment-provisioning.js';
import { up as createAdmissionGrievances } from './migrations/364-admission-grievances.js';
import { up as createAdmissionReportsDashboard } from './migrations/365-admission-reports-dashboard.js';
import { up as createApplicantAuth } from './migrations/366-applicant-auth.js';
import { up as createApplicantApplicationWorkflow } from './migrations/367-applicant-application-workflow.js';
import { up as createScholarshipsAidSchemeComplete } from './migrations/368-scholarships-aid-scheme-complete.js';
import { up as createAdmissionInternationalClaimsAccommodations } from './migrations/369-admission-international-claims-accommodations.js';
import { up as createAdmissionTransferCredit } from './migrations/370-admission-transfer-credit.js';
import { up as createAdmissionApplicantApiAdditions } from './migrations/373-admission-applicant-api-additions.js';
import { up as createSisStudentMaster } from './migrations/374-sis-student-master.js';
import { up as createSisGuardiansEducation } from './migrations/375-sis-guardians-education.js';
import { up as createSisDocuments } from './migrations/376-sis-documents.js';
import { up as createSisDataCorrections } from './migrations/377-sis-data-corrections.js';
import { up as createSisNumberRules } from './migrations/378-sis-number-rules.js';
import { up as createSisBatchSectionsAllocation } from './migrations/379-sis-batch-sections-allocation.js';
import { up as createSisImportJobs } from './migrations/380-sis-import-jobs.js';
import { up as createSisEnrollmentIntegrity } from './migrations/381-sis-enrollment-integrity.js';
import { up as createSisStatusWorkflow } from './migrations/382-sis-status-workflow.js';
import { up as createSisTransfers } from './migrations/383-sis-transfers.js';
import { up as createSisStanding } from './migrations/384-sis-standing.js';
import { up as createSisGraduationClearance } from './migrations/385-sis-graduation-clearance.js';
import { up as createSisHolds } from './migrations/386-sis-holds.js';
import { up as createSisIdCards } from './migrations/387-sis-id-cards.js';
import { up as createSisMedical } from './migrations/388-sis-medical.js';
import { up as createSisDiscipline } from './migrations/389-sis-discipline.js';
import { up as createSisGuardianPortalAccess } from './migrations/390-sis-guardian-portal-access.js';
import { up as createHrEmployeeMasterAdditions } from './migrations/391-hr-employee-master-additions.js';
import { up as createHrContractsLifecycle } from './migrations/392-hr-contracts-lifecycle.js';
import { up as createHrPayScalesTaxLoans } from './migrations/393-hr-pay-scales-tax-loans.js';
import { up as createHrLeaveRosterAttendanceInputs } from './migrations/394-hr-leave-roster-attendance-inputs.js';
import { up as createHrPayrollLifecycle } from './migrations/395-hr-payroll-lifecycle.js';
import { up as createHrWorkloadSupervisionVisiting } from './migrations/396-hr-workload-supervision-visiting.js';
import { up as createHrTrainingAppraisalAdditions } from './migrations/397-hr-training-appraisal-additions.js';
import { up as createHrSeparationClearanceSettlement } from './migrations/398-hr-separation-clearance-settlement.js';
import { up as createHrSelfServiceDashboard } from './migrations/399-hr-self-service-dashboard.js';
import { up as addAdminProfileUsername } from './migrations/400-admin-profile-username.js';
import { up as seedAdmissionSidebarPermissions } from './migrations/401-admission-sidebar-permissions.js';
import { up as createAdmissionConditionalOffersDeferralsCommittee } from './migrations/371-admission-conditional-offers-deferrals-committee.js';
import { up as createAdmissionCommunicationsReferralsPrivacy } from './migrations/372-admission-communications-referrals-privacy.js';
import { hrMigrations } from './hrMigrations.js';

const migrations = [
  { name: '001-phase2', run: up },
  { name: '002-auth-sessions', run: createAuthSessions },
  { name: '003-domain-account-foundation', run: createDomainAccountFoundation },
  { name: '004-admission-schema', run: createAdmissionSchema },
  { name: '005-document-reviewer', run: addDocumentReviewer },
  { name: '006-admission-wizard-fields', run: addAdmissionWizardFields },
  { name: '007-admission-requirements-and-payment-review', run: addAdmissionRequirementsAndPaymentReview },
  { name: '008-manual-admissions', run: addManualAdmissions },
  { name: '009-manual-document-audit', run: addManualDocumentAudit },
  { name: '010-database-test-registry', run: addDatabaseTestRegistry },
  { name: '011-admission-accounts', run: addAdmissionAccounts },
  { name: '012-admission-application-ownership', run: addAdmissionApplicationOwnership },
  { name: '013-academic-units', run: createAcademicUnits },
  { name: '014-department-academic-unit', run: addDepartmentAcademicUnit },
  { name: '015-degree-types', run: createDegreeTypes },
  { name: '016-degree-degree-type', run: addDegreeType },
  { name: '017-academic-years', run: createAcademicYears },
  { name: '018-semesters', run: createSemesters },
  { name: '019-academic-calendar-events', run: createAcademicCalendarEvents },
  { name: '020-course-catalogue', run: createCourseCatalogue },
  { name: '021-course-catalogue-indexes', run: addCourseCatalogueIndexes },
  { name: '022-curriculum-management', run: createCurriculumManagement },
  { name: '023-grading-and-academic-policies', run: createGradingAndPolicies },
  { name: '024-programme-requirements', run: createProgrammeRequirements },
  { name: '025-program-admission-pathway', run: addProgramAdmissionPathway },
  { name: '026-admission-selection-and-enrollment', run: createAdmissionSelectionAndEnrollment },
  { name: '027-direct-admission-only', run: enforceDirectAdmissionOnly },
  { name: '028-direct-admission-lifecycle', run: createDirectAdmissionLifecycle },
  { name: '029-admission-notifications', run: createAdmissionNotifications },
  { name: '030-enrollment-rejection', run: addEnrollmentRejectionFields },
  { name: '031-academic-foundation-completion', run: completeAcademicFoundation },
  { name: '032-manual-applicant-activation', run: createManualApplicantActivation },
  { name: '033-academic-structure-foundation', run: createAcademicStructureFoundation },
  { name: '034-course-structure-and-terms', run: createCourseStructureAndTerms },
  { name: '035-offerings-cohorts-pathways', run: createOfferingsCohortsPathways },
  { name: '036-hec-reference-data', run: seedHecReferenceData },
  { name: '037-admission-applicant-intake', run: createAdmissionApplicantIntake },
  { name: '038-admission-seats-waitlist', run: createAdmissionSeatsWaitlist },
  { name: '039-admission-fees-core', run: createAdmissionFeesCore },
  { name: '040-admission-scholarships', run: createAdmissionScholarships },
  { name: '041-admission-refunds-deferrals-transfers-letters', run: createAdmissionRefundsDeferralsTransfersLetters },
  { name: '042-student-id-and-admission-records', run: createStudentIdAndAdmissionRecords },
  { name: '043-admission-reference-data', run: seedAdmissionReferenceData },
  { name: '044-student-course-registration-and-progression', run: createStudentCourseRegistrationAndProgression },
  { name: '045-admission-policy-alignment', run: alignAdmissionPolicy },
  { name: '046-admission-fine-ledger', run: createAdmissionFineLedger },
  { name: '047-admission-email-outbox', run: createAdmissionEmailOutbox },
  { name: '048-student-university-email', run: addStudentUniversityEmail },
  { name: '049-admission-academic-handover', run: createAdmissionAcademicHandover },
  { name: '050-academic-structure-completion', run: completeAcademicStructure },
  { name: '051-curriculum-course-management-completion', run: completeCurriculumCourseManagement },
  { name: '052-student-academic-management', run: createStudentAcademicManagement },
  { name: '053-student-academic-schedule', run: addStudentAcademicSchedule },
  ...hrMigrations,
  { name: '118-admission-scholarship-types', run: addAdmissionScholarshipTypes },
  { name: '119-access-control-api', run: addAccessControlApi },
  { name: '120-academic-scheduling', run: createAcademicScheduling },
  { name: '121-access-control-groups', run: createAccessControlGroups },
  { name: '122-access-group-name-unique', run: ensureUniqueAccessGroupNames },
  { name: '123-admin-module-workspaces', run: createAdminModuleWorkspaces },
  { name: '124-academic-org-display-fields', run: addAcademicOrgDisplayFields },
  { name: '125-programme-master-fields', run: addProgrammeMasterFields },
  { name: '137-concurrency-foundation', run: createConcurrencyFoundation },
  { name: '138-content-posts', run: createContentPosts },
  { name: '139-academic-backbone-integrity', run: academicBackboneIntegrity },
  { name: '140-profile-course-grading-contracts', run: addProfileCourseGradingContracts },
  { name: '141-student-sis-relational-foundation', run: createStudentSisFoundation },
  { name: '142-student-id-roll-number-formats', run: addStudentRollNumberFormats },
  { name: '143-student-status-history-nullable-previous', run: allowNullPreviousStudentStatus },
  { name: '180-library', run: createLibrary },
  { name: '181-library-unpaid-fine-threshold', run: addLibraryUnpaidFineThreshold },
  { name: '200-student-finance-core', run: createStudentFinanceCore },
  { name: '201-finance-roles-permissions', run: createFinanceRolesPermissions },
  { name: '220-course-registration-and-attendance', run: createCourseRegistrationAndAttendance },
  { name: '221-scholarship-publication-visibility', run: addScholarshipPublicationVisibility },
  { name: '222-program-publication-visibility', run: addProgramPublicationVisibility },
  { name: '240-campus-facilities', run: createCampusFacilities },
  { name: '241-hostel', run: createHostel },
  { name: '242-transport', run: createTransport },
  { name: '243-operations-roles', run: createOperationsRoles },
  { name: '244-transport-subscription-requests', run: createTransportSubscriptionRequests },
  { name: '300-attendance-marking', run: createAttendanceMarking },
  { name: '301-assessment-schemes', run: createAssessmentSchemes },
  { name: '320-examination-scheduling', run: createExaminationScheduling },
  { name: '321-results-and-standing', run: createResultsAndStanding },
  { name: '322-transcripts-graduation', run: createTranscriptsGraduation },
  { name: '323-exam-controller-role', run: createExamControllerRole },
  { name: '324-admission-program-advertisements', run: createAdmissionProgramAdvertisements },
  { name: '325-academic-sidebar-and-catalog', run: createAcademicSidebarAndCatalog },
  { name: '326-academic-structure-workflows', run: createAcademicStructureWorkflows },
  { name: '327-calendar-teaching-operations', run: createCalendarTeachingOperations },
  { name: '328-assessment-results-degree-audit', run: createAssessmentResultsDegreeAudit },
  { name: '329-academic-dashboard-aggregates', run: createAcademicDashboardAggregates },
  { name: '330-program-degree-level-rules', run: createProgramDegreeLevelRules },
  { name: '331-degree-levels', run: createDegreeLevels },
  { name: '332-course-catalog', run: createCourseCatalog },
  { name: '333-course-prerequisites', run: createCoursePrerequisites },
  { name: '334-curricula', run: createCurricula },
  { name: '335-academic-years', run: createAcademicYearsApi },
  { name: '336-terms', run: createTermsApi },
  { name: '337-batches', run: createBatches },
  { name: '338-registration-windows', run: createRegistrationWindows },
  { name: '339-add-drop-advisors', run: createAddDropAdvisors },
  { name: '340-course-offering-workflows', run: createCourseOfferingWorkflows },
  { name: '341-academic-section-workflows', run: createAcademicSectionWorkflows },
  { name: '342-academic-timetable-workflows', run: createAcademicTimetableWorkflows },
  { name: '343-grading-scheme-management', run: createGradingSchemeManagement },
  { name: '344-academic-catalog-pages', run: createAcademicCatalogPages },
  { name: '345-curriculum-canonical-lifecycle', run: createCanonicalCurriculumLifecycle },
  { name: '346-program-minimum-graduation-cgpa', run: addProgramMinimumGraduationCgpa },
  { name: '347-clo-plo-mapping', run: addCloPloMapping },
  { name: '348-assessment-result-accountability', run: addAssessmentResultAccountability },
  { name: '349-convocation', run: createConvocation },
  { name: '350-admission-setup-cycles-seats-quotas', run: createAdmissionSetupCyclesSeatsQuotas },
  { name: '351-admission-eligibility-and-merit-formulas', run: createAdmissionEligibilityAndMeritFormulas },
  { name: '352-admission-applicants-and-applications', run: createAdmissionApplicantsAndApplications },
  { name: '353-admission-document-scrutiny', run: createAdmissionDocumentScrutiny },
  { name: '354-admission-leads', run: createAdmissionLeads },
  { name: '355-admission-test-sessions-allocation', run: createAdmissionTestSessionsAllocation },
  { name: '356-admission-test-marks-verification', run: createAdmissionTestMarksVerification },
  { name: '357-admission-interviews', run: createAdmissionInterviews },
  { name: '358-admission-merit-runs', run: createAdmissionMeritRuns },
  { name: '359-admission-offers', run: createAdmissionOffers },
  { name: '360-admission-seat-ledger-waitlist-letters', run: createAdmissionSeatLedgerWaitlistLetters },
  { name: '361-admission-payment-purpose-reconciliation', run: createAdmissionPaymentPurposeReconciliation },
  { name: '362-admission-enrollment-fee-entitlements', run: createAdmissionEnrollmentFeeEntitlements },
  { name: '363-admission-enrollment-provisioning', run: createAdmissionEnrollmentProvisioning },
  { name: '364-admission-grievances', run: createAdmissionGrievances },
  { name: '365-admission-reports-dashboard', run: createAdmissionReportsDashboard },
  { name: '366-applicant-auth', run: createApplicantAuth },
  { name: '367-applicant-application-workflow', run: createApplicantApplicationWorkflow },
  { name: '368-scholarships-aid-scheme-complete', run: createScholarshipsAidSchemeComplete },
  { name: '369-admission-international-claims-accommodations', run: createAdmissionInternationalClaimsAccommodations },
  { name: '370-admission-transfer-credit', run: createAdmissionTransferCredit },
  { name: '373-admission-applicant-api-additions', run: createAdmissionApplicantApiAdditions },
  { name: '374-sis-student-master', run: createSisStudentMaster },
  { name: '375-sis-guardians-education', run: createSisGuardiansEducation },
  { name: '376-sis-documents', run: createSisDocuments },
  { name: '377-sis-data-corrections', run: createSisDataCorrections },
  { name: '378-sis-number-rules', run: createSisNumberRules },
  { name: '379-sis-batch-sections-allocation', run: createSisBatchSectionsAllocation },
  { name: '380-sis-import-jobs', run: createSisImportJobs },
  { name: '381-sis-enrollment-integrity', run: createSisEnrollmentIntegrity },
  { name: '382-sis-status-workflow', run: createSisStatusWorkflow },
  { name: '383-sis-transfers', run: createSisTransfers },
  { name: '384-sis-standing', run: createSisStanding },
  { name: '385-sis-graduation-clearance', run: createSisGraduationClearance },
  { name: '386-sis-holds', run: createSisHolds },
  { name: '387-sis-id-cards', run: createSisIdCards },
  { name: '388-sis-medical', run: createSisMedical },
  { name: '389-sis-discipline', run: createSisDiscipline },
  { name: '390-sis-guardian-portal-access', run: createSisGuardianPortalAccess },
  { name: '391-hr-employee-master-additions', run: createHrEmployeeMasterAdditions },
  { name: '392-hr-contracts-lifecycle', run: createHrContractsLifecycle },
  { name: '393-hr-pay-scales-tax-loans', run: createHrPayScalesTaxLoans },
  { name: '394-hr-leave-roster-attendance-inputs', run: createHrLeaveRosterAttendanceInputs },
  { name: '395-hr-payroll-lifecycle', run: createHrPayrollLifecycle },
  { name: '396-hr-workload-supervision-visiting', run: createHrWorkloadSupervisionVisiting },
  { name: '397-hr-training-appraisal-additions', run: createHrTrainingAppraisalAdditions },
  { name: '398-hr-separation-clearance-settlement', run: createHrSeparationClearanceSettlement },
  { name: '399-hr-self-service-dashboard', run: createHrSelfServiceDashboard },
  { name: '400-admin-profile-username', run: addAdminProfileUsername },
  { name: '401-admission-sidebar-permissions', run: seedAdmissionSidebarPermissions },
  { name: '371-admission-conditional-offers-deferrals-committee', run: createAdmissionConditionalOffersDeferralsCommittee },
  { name: '372-admission-communications-referrals-privacy', run: createAdmissionCommunicationsReferralsPrivacy },
];

// Full names are the migration identity. Numeric prefixes are not unique in the
// historical set (118, 119 and 120), so sort deterministically without renaming files.
migrations.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

export async function runMigrations(): Promise<void> {
  const queryInterface = sequelize.getQueryInterface();
  if (!(await queryInterface.tableExists('schema_migrations'))) {
    await queryInterface.createTable('schema_migrations', {
      name: { type: DataTypes.STRING(120), primaryKey: true },
      applied_at: { type: DataTypes.DATE, allowNull: false },
    });
  }
  const appliedRows = await sequelize.query<{ name: string }>(
    'SELECT name FROM schema_migrations',
    { type: QueryTypes.SELECT },
  );
  const applied = new Set(appliedRows.map((row) => row.name));
  for (const migration of migrations) {
    if (applied.has(migration.name)) continue;
    await migration.run(queryInterface);
    await queryInterface.bulkInsert('schema_migrations', [{ name: migration.name, applied_at: new Date() }]);
  }
}
