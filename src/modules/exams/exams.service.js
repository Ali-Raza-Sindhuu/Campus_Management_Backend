import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, json, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const fail=(status,code,message,errors=[])=>new AppError(status,code,message,errors);
const invalid=(path,message)=>fail(422,'VALIDATION_FAILED','Please correct the highlighted fields',[{path,message}]);
const percent=(value)=>Math.round(Number(value)*100)/100;
// docs/02: DATETIME columns hold UTC. Store the instant, never a local wall-clock reading,
// otherwise the saved time shifts by the Karachi offset when it is read back.
const utcDateTime=(value)=>new Date(value).toISOString().slice(0,19).replace('T',' ');
const addMinutes=(localDateTime,minutes)=>{const wall=new Date(`${String(localDateTime).replace(' ','T')}Z`);wall.setUTCMinutes(wall.getUTCMinutes()+Number(minutes));return wall.toISOString().slice(0,19).replace('T',' ');};
const wallDay=(localDateTime)=>{const day=new Date(`${String(localDateTime).slice(0,10)}T00:00:00Z`).getUTCDay();return day||7;};

export async function listTerms(){return select("SELECT id,code,name,status,starts_on,ends_on FROM terms ORDER BY starts_on DESC");}
export async function listExamSections(termId){return select(`SELECT s.id,s.code,s.max_seats,s.enrolled_count,c.code AS course_code,c.title AS course_title,o.term_id FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id WHERE o.term_id=:termId AND s.status='active' ORDER BY c.code,s.code`,{termId});}
export async function listExamRooms(){return select("SELECT id,code,name,exam_capacity,room_type FROM rooms WHERE status='active' AND deleted_at IS NULL AND exam_capacity>0 ORDER BY code",{},['examCapacity']);}
export async function listExamUsers(search){return select(`SELECT id,full_name,email,username FROM users WHERE status='active' AND (:search IS NULL OR full_name LIKE :pattern OR email LIKE :pattern OR username LIKE :pattern) ORDER BY full_name LIMIT 50`,{search:search??null,pattern:`%${search??''}%`});}
export async function listStudentsForExams(search){return select(`SELECT id,registration_no,full_name FROM students WHERE status IN ('active','on_leave','probation','graduated') AND (:search IS NULL OR registration_no LIKE :pattern OR full_name LIKE :pattern) ORDER BY registration_no LIMIT 50`,{search:search??null,pattern:`%${search??''}%`});}

export async function getAssessmentScheme(sectionId){
 const scheme=await selectOne('SELECT id,class_section_id,status,version FROM assessment_schemes WHERE class_section_id=:sectionId',{sectionId});
 if(!scheme)return null;
 scheme.components=await select(`SELECT c.id,c.name,c.component_type,c.total_marks,c.weight_percent,c.clo_id,c.due_on,c.is_published,c.sort_order,
   (SELECT COUNT(*) FROM assessment_marks m WHERE m.component_id=c.id) AS marked_count
   FROM assessment_components c WHERE c.scheme_id=:schemeId ORDER BY c.sort_order,c.id`,{schemeId:scheme.id});
 return scheme;
}

export async function saveAssessmentScheme(sectionId,input,actor){
 const section=await selectOne('SELECT id FROM class_sections WHERE id=:sectionId',{sectionId});if(!section)throw notFound('Class section not found');
 if(input.components.reduce((sum,item)=>sum+Number(item.weightPercent),0)>100.001)throw invalid('components','Assessment weights cannot exceed 100%.');
 const before=await selectOne('SELECT * FROM assessment_schemes WHERE class_section_id=:sectionId',{sectionId});
 if(before?.status==='locked')throw fail(409,'VERSION_CONFLICT','The assessment scheme is locked.');
 if(before){const [{total}] = await sequelize.query('SELECT COUNT(*) AS total FROM assessment_marks m JOIN assessment_components c ON c.id=m.component_id WHERE c.scheme_id=(SELECT id FROM assessment_schemes WHERE class_section_id=:sectionId)',{replacements:{sectionId},type:QueryTypes.SELECT});if(Number(total)>0)throw fail(409,'VERSION_CONFLICT','Remove or publish existing marks before changing the scheme.');}
 const result=await sequelize.transaction(async(transaction)=>{
  let schemeId=before?.id;
  if(!schemeId)schemeId=await insertRow('assessment_schemes',{classSectionId:sectionId,status:'draft'},transaction);
  else {const changed=await sequelize.query('UPDATE assessment_schemes SET version=version+1 WHERE id=:id AND version=:version',{replacements:{id:schemeId,version:input.version},type:QueryTypes.BULKUPDATE,transaction});if(!changed)throw fail(409,'VERSION_CONFLICT','This assessment scheme changed. Reload and try again.');}
  await sequelize.query('DELETE FROM assessment_components WHERE scheme_id=:schemeId',{replacements:{schemeId},type:QueryTypes.BULKDELETE,transaction});
  for(let index=0;index<input.components.length;index++){
   const item=input.components[index];
   await insertRow('assessment_components',{schemeId,...item,sortOrder:index},transaction);
  }
  return schemeId;
 });
 await audit({userId:actor.userId,action:before?'update':'create',entityType:'assessment_scheme',entityId:result,before,after:input,context:actor.context});
 return getAssessmentScheme(sectionId);
}

export async function lockAssessmentScheme(sectionId,actor){
 const scheme=await selectOne('SELECT * FROM assessment_schemes WHERE class_section_id=:sectionId',{sectionId});if(!scheme)throw notFound('Assessment scheme not found');
 const components=await select('SELECT id,weight_percent FROM assessment_components WHERE scheme_id=:id',{id:scheme.id});
 const weight=components.reduce((sum,item)=>sum+Number(item.weightPercent),0);
 if(!components.length||Math.abs(weight-100)>0.01)throw invalid('components','Component weights must total exactly 100% before locking.');
 if(scheme.status==='locked')return getAssessmentScheme(sectionId);
 await sequelize.query("UPDATE assessment_schemes SET status='locked',version=version+1 WHERE id=:id AND status='draft'",{replacements:{id:scheme.id},type:QueryTypes.BULKUPDATE});
 await audit({userId:actor.userId,action:'lock',entityType:'assessment_scheme',entityId:scheme.id,before:scheme,after:{status:'locked',weightPercent:weight},context:actor.context});
 return getAssessmentScheme(sectionId);
}

export async function assessmentRoster(sectionId){
 return select(`SELECT e.id AS student_enrollment_id,s.registration_no,s.full_name FROM student_enrollments e JOIN students s ON s.id=e.student_id
   WHERE e.class_section_id=:sectionId AND e.status IN ('registered','completed') ORDER BY s.registration_no`,{sectionId});
}

export async function getComponentMarks(componentId){
 const component=await selectOne(`SELECT c.id,c.name,c.total_marks,c.is_published,sc.class_section_id FROM assessment_components c JOIN assessment_schemes sc ON sc.id=c.scheme_id WHERE c.id=:componentId`,{componentId});
 if(!component)throw notFound('Assessment component not found');
 const marks=await select(`SELECT c.id AS component_id,e.id AS student_enrollment_id,m.obtained_marks,COALESCE(m.is_absent,0) AS is_absent,m.remarks,s.registration_no,s.full_name
   FROM assessment_components c JOIN assessment_schemes sc ON sc.id=c.scheme_id JOIN student_enrollments e ON e.class_section_id=sc.class_section_id AND e.status IN ('registered','completed') JOIN students s ON s.id=e.student_id
   LEFT JOIN assessment_marks m ON m.component_id=c.id AND m.student_enrollment_id=e.id WHERE c.id=:componentId ORDER BY s.registration_no`,{componentId});
 return {...component,marks};
}

export async function saveComponentMarks(componentId,marks,actor){
 const component=await selectOne(`SELECT c.id,c.total_marks,c.is_published,sc.class_section_id FROM assessment_components c JOIN assessment_schemes sc ON sc.id=c.scheme_id WHERE c.id=:componentId`,{componentId});
 if(!component)throw notFound('Assessment component not found');if(component.isPublished)throw fail(409,'VERSION_CONFLICT','Published assessment marks are read-only.');
 const ids=[...new Set(marks.map(row=>String(row.studentEnrollmentId)))];if(ids.length!==marks.length)throw invalid('marks','A student may appear only once.');
 const roster=new Set((await assessmentRoster(component.classSectionId)).map(row=>String(row.studentEnrollmentId)));
 if(marks.some(row=>!roster.has(String(row.studentEnrollmentId))))throw invalid('marks','Every mark must belong to a student enrolled in this class section.');
 for(const row of marks){if(!row.isAbsent&&(row.obtainedMarks===null||Number(row.obtainedMarks)<0||Number(row.obtainedMarks)>Number(component.totalMarks)))throw invalid('marks','Obtained marks must be between zero and the component total.');}
 await sequelize.transaction(async(transaction)=>{
  for(const row of marks)await sequelize.query(`INSERT INTO assessment_marks (component_id,student_enrollment_id,obtained_marks,is_absent,remarks)
    VALUES (:componentId,:studentEnrollmentId,:obtainedMarks,:isAbsent,:remarks)
    ON DUPLICATE KEY UPDATE obtained_marks=VALUES(obtained_marks),is_absent=VALUES(is_absent),remarks=VALUES(remarks)`,{replacements:{componentId,studentEnrollmentId:row.studentEnrollmentId,obtainedMarks:row.isAbsent?0:row.obtainedMarks,isAbsent:Number(row.isAbsent),remarks:row.remarks??null},type:QueryTypes.INSERT,transaction});
 });
 await audit({userId:actor.userId,action:'marks_update',entityType:'assessment_component',entityId:componentId,after:{count:marks.length},context:actor.context});
 return getComponentMarks(componentId);
}

export async function publishComponent(componentId,actor){
 const component=await selectOne(`SELECT c.*,sc.status AS scheme_status FROM assessment_components c JOIN assessment_schemes sc ON sc.id=c.scheme_id WHERE c.id=:id`,{id:componentId});
 if(!component)throw notFound('Assessment component not found');if(component.schemeStatus!=='locked')throw fail(409,'VERSION_CONFLICT','Lock the assessment scheme before publishing marks.');
 const roster=await assessmentRoster((await selectOne('SELECT class_section_id FROM assessment_schemes WHERE id=(SELECT scheme_id FROM assessment_components WHERE id=:id)',{id:componentId})).classSectionId);
 const marked=new Set((await select('SELECT student_enrollment_id FROM assessment_marks WHERE component_id=:id',{id:componentId})).map(row=>String(row.studentEnrollmentId)));
 if(roster.some(row=>!marked.has(String(row.studentEnrollmentId))))throw invalid('marks','Enter marks for every enrolled student before publishing.');
 await sequelize.query('UPDATE assessment_components SET is_published=1 WHERE id=:id',{replacements:{id:componentId},type:QueryTypes.BULKUPDATE});
 await audit({userId:actor.userId,action:'publish',entityType:'assessment_component',entityId:componentId,context:actor.context});
 return getComponentMarks(componentId);
}

export async function studentAssessments(userId,sectionId){
 const enrollment=await selectOne(`SELECT e.id,e.status FROM student_enrollments e JOIN students s ON s.id=e.student_id WHERE s.user_id=:userId AND e.class_section_id=:sectionId`,{userId,sectionId});
 if(!enrollment)throw notFound('Course enrollment not found');
 const rows=await select(`SELECT c.id,c.name,c.component_type,c.total_marks,c.weight_percent,c.due_on,c.is_published,m.obtained_marks,m.is_absent,m.remarks
   FROM assessment_components c JOIN assessment_schemes sc ON sc.id=c.scheme_id LEFT JOIN assessment_marks m ON m.component_id=c.id AND m.student_enrollment_id=:enrollmentId
   WHERE sc.class_section_id=:sectionId ORDER BY c.sort_order,c.id`,{sectionId,enrollmentId:enrollment.id});
 return rows.map(row=>row.isPublished?row:{...row,obtainedMarks:null,isAbsent:false});
}

export async function studentResults(userId,termId){
 const profile=await selectOne('SELECT id FROM students WHERE user_id=:userId',{userId});if(!profile)throw fail(403,'PORTAL_FORBIDDEN','Student record is unavailable.');
 const holds=await select('SELECT blocks FROM student_holds WHERE student_id=:studentId AND released_at IS NULL',{studentId:profile.id});
 const blocked=holds.some(item=>{const blocks=json(item.blocks,[]);return blocks.includes('results')||blocks.includes('transcript');});
 if(blocked)throw fail(423,'WINDOW_CLOSED','An active hold blocks access to results or transcripts.');
 const results=await select(`SELECT tr.id AS term_result_id,tr.term_id,t.code AS term_code,tr.attempted_credits,tr.earned_credits,tr.sgpa,tr.cgpa,
   r.id AS result_id,r.total_percent,r.letter_grade,r.grade_point,r.credit_hours,r.is_passed,r.result_status,
   c.code AS course_code,c.title AS course_title,cs.code AS section_code
   FROM term_results tr JOIN terms t ON t.id=tr.term_id
   LEFT JOIN student_enrollments e ON e.student_id=tr.student_id AND e.term_id=tr.term_id
   LEFT JOIN student_course_results r ON r.student_enrollment_id=e.id
   LEFT JOIN class_sections cs ON cs.id=e.class_section_id LEFT JOIN course_offerings o ON o.id=cs.course_offering_id LEFT JOIN courses c ON c.id=o.course_id
   WHERE tr.student_id=:studentId ${termId?'AND tr.term_id=:termId':''} ORDER BY t.starts_on DESC,c.code`,{studentId:profile.id,termId});
 return results;
}

export async function studentTranscript(userId){
 const profile=await selectOne('SELECT id,registration_no,full_name FROM students WHERE user_id=:userId',{userId});if(!profile)throw fail(403,'PORTAL_FORBIDDEN','Student record is unavailable.');
 const results=await studentResults(userId);
 return {student:profile,results,issuedTranscripts:await select('SELECT transcript_no,transcript_type,issued_on FROM transcripts WHERE student_id=:studentId ORDER BY issued_on DESC',{studentId:profile.id})};
}

export async function listSectionResults(termId){
 // s.id, not sr.class_section_id: the section_results row does not exist until grades are started.
 return select(`SELECT sr.id AS section_result_id,s.id AS class_section_id,sr.status,sr.submitted_by,sr.return_note,sr.version,s.code AS section_code,c.code AS course_code,c.title AS course_title,
   o.term_id,COUNT(DISTINCT e.id) AS enrollment_count,COUNT(DISTINCT r.id) AS published_count
   FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
   LEFT JOIN section_results sr ON sr.class_section_id=s.id LEFT JOIN student_enrollments e ON e.class_section_id=s.id AND e.status IN ('registered','completed')
   LEFT JOIN student_course_results r ON r.student_enrollment_id=e.id WHERE o.term_id=:termId
   GROUP BY sr.id,s.id,sr.status,sr.submitted_by,sr.return_note,sr.version,s.code,c.code,c.title,o.term_id ORDER BY c.code,s.code`,{termId});
}

export async function submitSectionResults(sectionId,actor){
 const scheme=await getAssessmentScheme(sectionId);if(!scheme||scheme.status!=='locked')throw fail(409,'VERSION_CONFLICT','Lock the assessment scheme before submitting results.');
 const components=scheme.components;const roster=await assessmentRoster(sectionId);
 if(!roster.length)throw invalid('sectionId','There are no enrolled students in this section.');
 for(const component of components){if(!component.isPublished)throw fail(409,'VERSION_CONFLICT',`Publish ${component.name} marks before submitting results.`);const marks=await select('SELECT student_enrollment_id FROM assessment_marks WHERE component_id=:id',{id:component.id});const marked=new Set(marks.map(m=>String(m.studentEnrollmentId)));if(roster.some(row=>!marked.has(String(row.studentEnrollmentId))))throw invalid('marks',`Enter marks for every student in ${component.name}.`);}
 const existing=await selectOne('SELECT * FROM section_results WHERE class_section_id=:sectionId',{sectionId});
 if(existing&&existing.status!=='draft')throw fail(409,'VERSION_CONFLICT','This section result is already submitted or approved.');
 if(existing)await sequelize.query("UPDATE section_results SET status='submitted',submitted_by=:userId,return_note=NULL,version=version+1 WHERE id=:id",{replacements:{id:existing.id,userId:actor.userId},type:QueryTypes.BULKUPDATE});
 else await insertRow('section_results',{classSectionId:sectionId,status:'submitted',submittedBy:actor.userId,approvals:{}});
 await audit({userId:actor.userId,action:'submit',entityType:'section_result',entityId:existing?.id??sectionId,context:actor.context});
 return selectOne('SELECT * FROM section_results WHERE class_section_id=:sectionId',{sectionId});
}

async function computeSectionResults(sectionId,transaction){
 const scheme=await selectOne('SELECT id FROM assessment_schemes WHERE class_section_id=:sectionId AND status=\'locked\'',{sectionId});
 if(!scheme)throw fail(409,'VERSION_CONFLICT','A locked assessment scheme is required to publish grades.');
 const components=await sequelize.query('SELECT id,total_marks,weight_percent FROM assessment_components WHERE scheme_id=:schemeId',{replacements:{schemeId:scheme.id},type:QueryTypes.SELECT,transaction});
 const [gradeScheme]=await sequelize.query(`SELECT gs.id FROM class_sections cs LEFT JOIN grading_schemes gs ON gs.id=cs.grading_scheme_id WHERE cs.id=:sectionId`,{replacements:{sectionId},type:QueryTypes.SELECT,transaction});
 const schemeId=gradeScheme?.id??(await sequelize.query('SELECT id FROM grading_schemes WHERE is_default=1 LIMIT 1',{type:QueryTypes.SELECT,transaction}))[0]?.id;
 if(!schemeId)throw fail(409,'VALIDATION_FAILED','Set a default grading scheme before publishing results.');
 const bands=await sequelize.query('SELECT letter,min_percent,max_percent,grade_point,is_passing FROM grading_scheme_bands WHERE grading_scheme_id=:schemeId ORDER BY min_percent DESC',{replacements:{schemeId},type:QueryTypes.SELECT,transaction});
 const [section]=await sequelize.query(`SELECT o.term_id,c.id AS course_id,c.credit_hours_theory+c.credit_hours_lab AS credit_hours FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id WHERE s.id=:sectionId`,{replacements:{sectionId},type:QueryTypes.SELECT,transaction});
 const roster=await sequelize.query("SELECT id,student_id FROM student_enrollments WHERE class_section_id=:sectionId AND status IN ('registered','completed')",{replacements:{sectionId},type:QueryTypes.SELECT,transaction});
 for(const enrollment of roster){
  let total=0;
  for(const component of components){const [mark]=await sequelize.query('SELECT obtained_marks,is_absent FROM assessment_marks WHERE component_id=:componentId AND student_enrollment_id=:enrollmentId',{replacements:{componentId:component.id,enrollmentId:enrollment.id},type:QueryTypes.SELECT,transaction});if(!mark)throw invalid('marks','A component mark is missing.');total+=mark.is_absent?0:(Number(mark.obtained_marks)/Number(component.total_marks))*Number(component.weight_percent);}
  total=percent(total);// Bands come back highest floor first, so the first band at or below the aggregate is the right
  // one. Matching the floor alone keeps fractional aggregates (79.5%) from falling between bands.
  const band=bands.find(item=>total>=Number(item.min_percent));if(!band)throw fail(409,'VALIDATION_FAILED',`No grading band covers ${total}%.`);
  const quality=percent(Number(band.grade_point)*Number(section.credit_hours));
  await sequelize.query(`INSERT INTO student_course_results (student_enrollment_id,total_percent,letter_grade,grade_point,quality_points,credit_hours,is_passed,result_status)
    VALUES (:enrollmentId,:total,:letter,:gradePoint,:quality,:creditHours,:passed,'published') ON DUPLICATE KEY UPDATE total_percent=VALUES(total_percent),letter_grade=VALUES(letter_grade),grade_point=VALUES(grade_point),quality_points=VALUES(quality_points),credit_hours=VALUES(credit_hours),is_passed=VALUES(is_passed),result_status='published'`,{replacements:{enrollmentId:enrollment.id,total,letter:band.letter,gradePoint:band.grade_point,quality,creditHours:section.credit_hours,passed:Number(band.is_passing)},type:QueryTypes.INSERT,transaction});
  await sequelize.query("UPDATE student_enrollments SET status='completed' WHERE id=:id AND status='registered'",{replacements:{id:enrollment.id},type:QueryTypes.BULKUPDATE,transaction});
 }
 const studentIds=[...new Set(roster.map(item=>String(item.student_id)))];
 for(const studentId of studentIds){
  const byTerm=await sequelize.query(`SELECT COALESCE(SUM(r.credit_hours),0) attempted,COALESCE(SUM(IF(r.is_passed=1,r.credit_hours,0)),0) earned,
    COALESCE(SUM(r.quality_points),0) quality FROM student_course_results r JOIN student_enrollments e ON e.id=r.student_enrollment_id WHERE e.student_id=:studentId AND e.term_id=:termId`,{replacements:{studentId,termId:section.term_id},type:QueryTypes.SELECT,transaction});
  const all=await sequelize.query(`SELECT COALESCE(SUM(r.credit_hours),0) attempted,COALESCE(SUM(IF(r.is_passed=1,r.credit_hours,0)),0) earned,COALESCE(SUM(r.quality_points),0) quality FROM student_course_results r JOIN student_enrollments e ON e.id=r.student_enrollment_id WHERE e.student_id=:studentId`,{replacements:{studentId},type:QueryTypes.SELECT,transaction});
  // SUM() returns a decimal string, and '0.00' is truthy — coerce before testing and dividing.
  const current=byTerm[0],cumulative=all[0];
  const gpa=(row)=>{const attempted=Number(row.attempted);return attempted?percent(Number(row.quality)/attempted):0;};
  const sgpa=gpa(current),cgpa=gpa(cumulative);
  await sequelize.query(`INSERT INTO term_results (student_id,term_id,attempted_credits,earned_credits,sgpa,cgpa) VALUES (:studentId,:termId,:attempted,:earned,:sgpa,:cgpa)
    ON DUPLICATE KEY UPDATE attempted_credits=VALUES(attempted_credits),earned_credits=VALUES(earned_credits),sgpa=VALUES(sgpa),cgpa=VALUES(cgpa)`,{replacements:{studentId,termId:section.term_id,attempted:current.attempted,earned:current.earned,sgpa,cgpa},type:QueryTypes.INSERT,transaction});
  await sequelize.query('UPDATE students SET cgpa=:cgpa,earned_credits=:earned,version=version+1 WHERE id=:studentId',{replacements:{cgpa,earned:cumulative.earned,studentId},type:QueryTypes.BULKUPDATE,transaction});
 }
}

export async function transitionSectionResult(sectionId,action,note,actor){
 const record=await selectOne('SELECT * FROM section_results WHERE class_section_id=:sectionId',{sectionId});if(!record)throw notFound('Section result not found');
 const transitions={return:['submitted','hod_approved'],approve:['submitted'],controller_approve:['hod_approved'],publish:['controller_approved']};
 if(!transitions[action]?.includes(record.status))throw fail(409,'VERSION_CONFLICT','Section result cannot move to that status.');
 const next={return:'draft',approve:'hod_approved',controller_approve:'controller_approved',publish:'published'}[action];
 await sequelize.transaction(async(transaction)=>{
  const [current]=await sequelize.query('SELECT id,status,version,approvals FROM section_results WHERE id=:id FOR UPDATE',{replacements:{id:record.id},type:QueryTypes.SELECT,transaction});
  if(!current||current.version!==record.version||!transitions[action]?.includes(current.status))throw fail(409,'VERSION_CONFLICT','This result changed while the approval was in progress. Reload and try again.');
  if(action==='publish')await computeSectionResults(sectionId,transaction);
  const approvals=json(current.approvals,{});approvals[action]={userId:actor.userId,at:new Date().toISOString(),note:note??null};
  const changed=await sequelize.query('UPDATE section_results SET status=:status,return_note=:note,approvals=:approvals,version=version+1 WHERE id=:id AND version=:version',{replacements:{status:next,note:action==='return'?note:null,approvals:JSON.stringify(approvals),id:record.id,version:record.version},type:QueryTypes.BULKUPDATE,transaction});
  if(!changed)throw fail(409,'VERSION_CONFLICT','This result was already reviewed.');
 });
 await audit({userId:actor.userId,action,entityType:'section_result',entityId:record.id,before:record,after:{status:next,note},context:actor.context});
 return selectOne('SELECT * FROM section_results WHERE id=:id',{id:record.id});
}

export async function listExamSessions(termId){
 return select(`SELECT x.id,x.term_id,x.exam_type,x.class_section_id,x.starts_at,x.duration_min,x.status,s.code AS section_code,c.code AS course_code,c.title AS course_title,
   (SELECT GROUP_CONCAT(r.code ORDER BY r.code SEPARATOR ', ') FROM exam_room_allocations a JOIN rooms r ON r.id=a.room_id WHERE a.exam_session_id=x.id) AS rooms
   FROM exam_sessions x JOIN class_sections s ON s.id=x.class_section_id JOIN course_offerings o ON o.id=s.course_offering_id JOIN courses c ON c.id=o.course_id
   WHERE x.term_id=:termId ORDER BY x.starts_at,c.code`,{termId});
}

export async function createExamSession(input,actor){
 const section=await selectOne('SELECT s.id,o.term_id FROM class_sections s JOIN course_offerings o ON o.id=s.course_offering_id WHERE s.id=:id',{id:input.classSectionId});
 if(!section||Number(section.termId)!==Number(input.termId))throw invalid('classSectionId','Choose a class section from this term.');
 const starts=new Date(input.startsAt);const ends=new Date(starts.getTime()+input.durationMin*60000);
 const conflict=await selectOne(`SELECT other.id,other.exam_type FROM student_enrollments mine JOIN exam_sessions other ON other.class_section_id=mine.class_section_id AND other.term_id=mine.term_id AND other.status<>'cancelled'
   JOIN student_enrollments theirs ON theirs.class_section_id=:sectionId AND theirs.student_id=mine.student_id AND theirs.term_id=:termId
   WHERE mine.term_id=:termId AND mine.status IN ('registered','completed') AND other.starts_at < :endsAt AND DATE_ADD(other.starts_at,INTERVAL other.duration_min MINUTE) > :startsAt LIMIT 1`,{sectionId:input.classSectionId,termId:input.termId,startsAt:starts.toISOString().slice(0,19).replace('T',' '),endsAt:ends.toISOString().slice(0,19).replace('T',' ')});
 if(conflict)throw fail(409,'SCHEDULE_CONFLICT','This exam conflicts with another exam for at least one student.');
 const startsAt=utcDateTime(input.startsAt);const endsAt=addMinutes(startsAt,input.durationMin);
 const finalClash=await selectOne(`SELECT id FROM exam_sessions WHERE term_id=:termId AND status<>'cancelled' AND starts_at < :endsAt AND DATE_ADD(starts_at,INTERVAL duration_min MINUTE) > :startsAt AND class_section_id <> :sectionId LIMIT 1`,{termId:input.termId,startsAt,endsAt,sectionId:input.classSectionId});
 if(finalClash){const shared=await selectOne(`SELECT 1 FROM student_enrollments a JOIN student_enrollments b ON b.student_id=a.student_id AND b.term_id=a.term_id JOIN exam_sessions x ON x.class_section_id=a.class_section_id AND x.term_id=a.term_id WHERE x.id=:examId AND b.class_section_id=:sectionId LIMIT 1`,{examId:finalClash.id,sectionId:input.classSectionId});if(shared)throw fail(409,'SCHEDULE_CONFLICT','This exam conflicts with another scheduled exam.');}
 const id=await insertRow('exam_sessions',{...input,startsAt,status:'scheduled'});
 await audit({userId:actor.userId,action:'create',entityType:'exam_session',entityId:id,after:input,context:actor.context});
 return selectOne('SELECT * FROM exam_sessions WHERE id=:id',{id});
}

export async function transitionExamSession(id,status,actor){
 const session=await selectOne('SELECT * FROM exam_sessions WHERE id=:id',{id});if(!session)throw notFound('Exam session not found');
 if(!['scheduled','published'].includes(session.status)||!['published','cancelled'].includes(status))throw fail(409,'VERSION_CONFLICT','Exam session cannot move to that status.');
 await sequelize.query('UPDATE exam_sessions SET status=:status,version=version+1 WHERE id=:id AND version=:version',{replacements:{id,status,version:session.version},type:QueryTypes.BULKUPDATE});
 await audit({userId:actor.userId,action:status,entityType:'exam_session',entityId:id,before:session,after:{status},context:actor.context});
 return selectOne('SELECT * FROM exam_sessions WHERE id=:id',{id});
}

export async function allocateExamRoom(sessionId,input,actor){
 const session=await selectOne('SELECT * FROM exam_sessions WHERE id=:id',{id:sessionId});if(!session)throw notFound('Exam session not found');if(session.status==='cancelled')throw fail(409,'VERSION_CONFLICT','Cancelled exams cannot use rooms.');
 const room=await selectOne('SELECT id,code,exam_capacity FROM rooms WHERE id=:id AND status=\'active\' AND deleted_at IS NULL',{id:input.roomId});if(!room)throw invalid('roomId','Choose an active exam room.');
 const roster=await selectOne("SELECT COUNT(*) AS total FROM student_enrollments WHERE class_section_id=:sectionId AND term_id=:termId AND status IN ('registered','completed')",{sectionId:session.classSectionId,termId:session.termId});
 const seats=Number(input.seatsAllocated??roster.total);if(seats>Number(room.examCapacity))throw invalid('seatsAllocated',`Room ${room.code} holds only ${room.examCapacity} exam seats.`);
 const startsAt=utcDateTime(session.startsAt);const endsAt=addMinutes(startsAt,session.durationMin);
 const bookingClash=await selectOne(`SELECT id FROM room_bookings WHERE room_id=:roomId AND status='confirmed' AND starts_at < :endsAt AND ends_at > :startsAt LIMIT 1`,{roomId:room.id,startsAt,endsAt});
 if(bookingClash)throw fail(409,'SCHEDULE_CONFLICT','The exam room is booked during this session.');
 const slotClash=await selectOne(`SELECT ts.id FROM timetable_slots ts JOIN class_sections cs ON cs.id=ts.class_section_id JOIN course_offerings o ON o.id=cs.course_offering_id WHERE ts.room_id=:roomId AND o.term_id=:termId AND ts.day_of_week=:dayOfWeek AND ts.start_time < :endTime AND ts.end_time > :startTime LIMIT 1`,{roomId:room.id,termId:session.termId,dayOfWeek:wallDay(startsAt),startTime:startsAt.slice(11),endTime:endsAt.slice(11)});
 if(slotClash)throw fail(409,'SCHEDULE_CONFLICT','The room is assigned to a class during that exam time.');
 const allocation=await sequelize.transaction(async(transaction)=>{
  const bookingId=await insertRow('room_bookings',{roomId:room.id,startsAt,endsAt,bookingType:'exam',sourceType:'exam_session',sourceId:session.id,title:`${session.examType} examination`,bookedBy:actor.userId,status:'confirmed'},transaction);
  const id=await insertRow('exam_room_allocations',{examSessionId:sessionId,roomId:room.id,roomBookingId:bookingId,seatsAllocated:seats},transaction);
  return{id,bookingId};
 });
 await audit({userId:actor.userId,action:'allocate_room',entityType:'exam_session',entityId:sessionId,after:{roomId:room.id,seatsAllocated:seats},context:actor.context});
 return selectOne('SELECT * FROM exam_room_allocations WHERE id=:id',{id:allocation.id});
}

export async function listExamAllocations(sessionId){
 return select(`SELECT a.id,a.exam_session_id,a.room_id,a.seats_allocated,r.code AS room_code,r.name AS room_name,r.exam_capacity,
  (SELECT COUNT(*) FROM exam_seats s WHERE s.exam_room_allocation_id=a.id) AS assigned_seats FROM exam_room_allocations a JOIN rooms r ON r.id=a.room_id WHERE a.exam_session_id=:sessionId ORDER BY r.code`,{sessionId});
}

export async function generateExamSeats(sessionId,allocationIds,actor){
 const session=await selectOne('SELECT * FROM exam_sessions WHERE id=:id',{id:sessionId});if(!session)throw notFound('Exam session not found');
 const roster=await select(`SELECT e.id,s.registration_no FROM student_enrollments e JOIN students s ON s.id=e.student_id WHERE e.class_section_id=:sectionId AND e.term_id=:termId AND e.status IN ('registered','completed') ORDER BY s.registration_no`,{sectionId:session.classSectionId,termId:session.termId});
 const allocations=await select('SELECT id,seats_allocated,room_id FROM exam_room_allocations WHERE exam_session_id=:sessionId AND id IN (:ids) ORDER BY room_id',{sessionId,ids:allocationIds});if(!allocations.length)throw invalid('allocationIds','Choose at least one room allocation.');
 const capacity=allocations.reduce((sum,row)=>sum+Number(row.seatsAllocated),0);if(capacity<roster.length)throw fail(409,'CAPACITY_EXCEEDED','Allocated rooms do not have enough seats for all enrolled students.');
 await sequelize.transaction(async(transaction)=>{
  await sequelize.query('DELETE FROM exam_seats WHERE exam_room_allocation_id IN (SELECT id FROM exam_room_allocations WHERE exam_session_id=:sessionId)',{replacements:{sessionId},type:QueryTypes.BULKDELETE,transaction});
  let cursor=0;
  for(const allocation of allocations){
   for(let seat=1;seat<=Number(allocation.seatsAllocated)&&cursor<roster.length;seat++,cursor++)await insertRow('exam_seats',{examRoomAllocationId:allocation.id,studentEnrollmentId:roster[cursor].id,seatNo:`${String.fromCharCode(65+allocations.indexOf(allocation))}-${String(seat).padStart(3,'0')}`},transaction);
  }
 });
 await audit({userId:actor.userId,action:'generate_seating',entityType:'exam_session',entityId:sessionId,after:{studentCount:roster.length,allocationIds},context:actor.context});
 return listSeats(sessionId);
}
export async function listSeats(sessionId){return select(`SELECT a.id AS allocation_id,r.code AS room_code,x.seat_no,s.registration_no,s.full_name FROM exam_seats x JOIN exam_room_allocations a ON a.id=x.exam_room_allocation_id JOIN rooms r ON r.id=a.room_id JOIN student_enrollments e ON e.id=x.student_enrollment_id JOIN students s ON s.id=e.student_id WHERE a.exam_session_id=:sessionId ORDER BY r.code,x.seat_no`,{sessionId});}

export async function assignInvigilator(allocationId,userId,role,actor){
 const allocation=await selectOne('SELECT id FROM exam_room_allocations WHERE id=:id',{id:allocationId});if(!allocation)throw notFound('Room allocation not found');
 await sequelize.query('INSERT INTO invigilation_duties (exam_room_allocation_id,user_id,role) VALUES (:allocationId,:userId,:role) ON DUPLICATE KEY UPDATE role=VALUES(role)',{replacements:{allocationId,userId,role},type:QueryTypes.INSERT});await audit({userId:actor.userId,action:'assign_invigilator',entityType:'exam_room_allocation',entityId:allocationId,after:{userId,role},context:actor.context});return selectOne('SELECT id FROM invigilation_duties WHERE exam_room_allocation_id=:allocationId AND user_id=:userId',{allocationId,userId});
}
export async function listInvigilators(sessionId){return select(`SELECT d.id,d.exam_room_allocation_id,d.user_id,d.role,u.full_name,u.email,r.code AS room_code FROM invigilation_duties d JOIN exam_room_allocations a ON a.id=d.exam_room_allocation_id JOIN rooms r ON r.id=a.room_id JOIN users u ON u.id=d.user_id WHERE a.exam_session_id=:sessionId ORDER BY r.code,d.role,u.full_name`,{sessionId});}

export async function listGradeChanges(status){return select(`SELECT g.id,g.student_course_result_id,g.old_grade,g.new_grade,g.reason,g.status,g.version,s.registration_no,s.full_name,c.code AS course_code,c.title AS course_title
 FROM grade_change_requests g JOIN student_course_results r ON r.id=g.student_course_result_id JOIN student_enrollments e ON e.id=r.student_enrollment_id JOIN students s ON s.id=e.student_id JOIN class_sections cs ON cs.id=e.class_section_id JOIN course_offerings o ON o.id=cs.course_offering_id JOIN courses c ON c.id=o.course_id
 WHERE (:status IS NULL OR g.status=:status) ORDER BY g.id DESC`,{status:status??null});}
export async function createGradeChange(input,actor){
 const result=await selectOne('SELECT id,letter_grade FROM student_course_results WHERE id=:id',{id:input.studentCourseResultId});if(!result)throw notFound('Published course result not found');
 if(result.letterGrade===input.newGrade)throw invalid('newGrade','Choose a different grade.');
 const id=await insertRow('grade_change_requests',{studentCourseResultId:input.studentCourseResultId,oldGrade:result.letterGrade,newGrade:input.newGrade,reason:input.reason,requestedBy:actor.userId,status:'pending',approvals:{}});
 await audit({userId:actor.userId,action:'create',entityType:'grade_change_request',entityId:id,after:input,context:actor.context});return{id};
}
async function refreshStudentGpa(studentId,transaction){
 const terms=await sequelize.query('SELECT DISTINCT term_id FROM student_enrollments WHERE student_id=:studentId',{replacements:{studentId},type:QueryTypes.SELECT,transaction});
 const all=await sequelize.query(`SELECT COALESCE(SUM(r.credit_hours),0) attempted,COALESCE(SUM(IF(r.is_passed=1,r.credit_hours,0)),0) earned,COALESCE(SUM(r.quality_points),0) quality FROM student_course_results r JOIN student_enrollments e ON e.id=r.student_enrollment_id WHERE e.student_id=:studentId`,{replacements:{studentId},type:QueryTypes.SELECT,transaction});
 for(const {term_id:termId} of terms){const [row]=await sequelize.query(`SELECT COALESCE(SUM(r.credit_hours),0) attempted,COALESCE(SUM(IF(r.is_passed=1,r.credit_hours,0)),0) earned,COALESCE(SUM(r.quality_points),0) quality FROM student_course_results r JOIN student_enrollments e ON e.id=r.student_enrollment_id WHERE e.student_id=:studentId AND e.term_id=:termId`,{replacements:{studentId,termId},type:QueryTypes.SELECT,transaction});const sgpa=row.attempted?percent(row.quality/row.attempted):0;const cgpa=all[0].attempted?percent(all[0].quality/all[0].attempted):0;
  await sequelize.query(`INSERT INTO term_results (student_id,term_id,attempted_credits,earned_credits,sgpa,cgpa) VALUES (:studentId,:termId,:attempted,:earned,:sgpa,:cgpa) ON DUPLICATE KEY UPDATE attempted_credits=VALUES(attempted_credits),earned_credits=VALUES(earned_credits),sgpa=VALUES(sgpa),cgpa=VALUES(cgpa)`,{replacements:{studentId,termId,attempted:row.attempted,earned:row.earned,sgpa,cgpa},type:QueryTypes.INSERT,transaction});}
 await sequelize.query('UPDATE students SET cgpa=:cgpa,earned_credits=:earned,version=version+1 WHERE id=:studentId',{replacements:{studentId,cgpa:Number(all[0].attempted)?percent(Number(all[0].quality)/Number(all[0].attempted)):0,earned:all[0].earned},type:QueryTypes.BULKUPDATE,transaction});
}
export async function reviewGradeChange(id,decision,note,version,actor){
 const request=await selectOne(`SELECT g.*,r.student_enrollment_id,r.letter_grade FROM grade_change_requests g JOIN student_course_results r ON r.id=g.student_course_result_id WHERE g.id=:id`,{id});if(!request)throw notFound('Grade change request not found');
 const transitions={approve:['pending'],controller_approve:['hod_approved'],reject:['pending','hod_approved']};if(!transitions[decision]?.includes(request.status)||Number(request.version)!==Number(version))throw fail(409,'VERSION_CONFLICT','This grade change has already changed. Reload and try again.');
 await sequelize.transaction(async(transaction)=>{
  const [locked]=await sequelize.query('SELECT status,version,approvals FROM grade_change_requests WHERE id=:id FOR UPDATE',{replacements:{id},type:QueryTypes.SELECT,transaction});
  if(!locked||locked.status!==request.status||Number(locked.version)!==Number(version))throw fail(409,'VERSION_CONFLICT','This grade change was reviewed by another user.');
  const approvals=json(locked.approvals,{});approvals[decision]={userId:actor.userId,at:new Date().toISOString(),note:note??null};
  if(decision==='controller_approve'){
   const [grade]=await sequelize.query(`SELECT b.grade_point,b.is_passing,r.credit_hours FROM student_course_results r JOIN student_enrollments e ON e.id=r.student_enrollment_id JOIN class_sections cs ON cs.id=e.class_section_id LEFT JOIN grading_schemes gs ON gs.id=cs.grading_scheme_id JOIN grading_scheme_bands b ON b.grading_scheme_id=COALESCE(gs.id,(SELECT id FROM grading_schemes WHERE is_default=1 LIMIT 1)) AND b.letter=:letter WHERE r.id=:resultId`,{replacements:{letter:request.newGrade,resultId:request.studentCourseResultId},type:QueryTypes.SELECT,transaction});
   if(!grade)throw invalid('newGrade','Choose a letter grade from the section grading scheme.');
   const quality=percent(Number(grade.grade_point)*Number(grade.credit_hours));await sequelize.query("UPDATE student_course_results SET letter_grade=:letter,grade_point=:gradePoint,quality_points=:quality,is_passed=:passed,result_status='changed' WHERE id=:id",{replacements:{letter:request.newGrade,gradePoint:grade.grade_point,quality,passed:Number(grade.is_passing),id:request.studentCourseResultId},type:QueryTypes.BULKUPDATE,transaction});
   const [owner]=await sequelize.query('SELECT student_id FROM student_enrollments WHERE id=:id',{replacements:{id:request.studentEnrollmentId},type:QueryTypes.SELECT,transaction});await refreshStudentGpa(owner.student_id,transaction);
  }
  const status={approve:'hod_approved',controller_approve:'approved',reject:'rejected'}[decision];const changed=await sequelize.query('UPDATE grade_change_requests SET status=:status,approvals=:approvals,version=version+1 WHERE id=:id AND version=:version',{replacements:{status,approvals:JSON.stringify(approvals),id,version},type:QueryTypes.BULKUPDATE,transaction});if(!changed)throw fail(409,'VERSION_CONFLICT','This grade change was already reviewed.');
 });
 await audit({userId:actor.userId,action:decision,entityType:'grade_change_request',entityId:id,before:request,after:{decision,note},context:actor.context});return selectOne('SELECT * FROM grade_change_requests WHERE id=:id',{id});
}

export async function listTranscripts(search){return select(`SELECT t.id,t.student_id,t.transcript_no,t.transcript_type,t.issued_on,s.registration_no,s.full_name FROM transcripts t JOIN students s ON s.id=t.student_id WHERE (:search IS NULL OR s.registration_no LIKE :pattern OR s.full_name LIKE :pattern) ORDER BY t.issued_on DESC`,{search:search??null,pattern:`%${search??''}%`});}
export async function issueTranscript(studentId,type,actor){
 const profile=await selectOne('SELECT id,registration_no FROM students WHERE id=:id',{id:studentId});if(!profile)throw notFound('Student not found');
 const transcriptId=await insertRow('transcripts',{studentId,transcriptNo:`PENDING-${Date.now()}-${studentId}`,transcriptType:type,issuedBy:actor.userId});
 const number=`TR-${new Date().getFullYear()}-${String(transcriptId).padStart(8,'0')}`;
 await sequelize.query('UPDATE transcripts SET transcript_no=:number WHERE id=:id',{replacements:{number,id:transcriptId},type:QueryTypes.BULKUPDATE});
 await audit({userId:actor.userId,action:'issue',entityType:'transcript',entityId:transcriptId,after:{studentId,type,number},context:actor.context});return selectOne('SELECT * FROM transcripts WHERE id=:id',{id:transcriptId});
}

export async function runDegreeAudit(studentId,actor){
 const student=await selectOne(`SELECT s.id,s.registration_no,s.full_name,s.cgpa,b.curriculum_id FROM students s LEFT JOIN batches b ON b.id=s.batch_id WHERE s.id=:studentId`,{studentId});if(!student)throw notFound('Student not found');if(!student.curriculumId)throw fail(409,'VALIDATION_FAILED','Assign the student to a batch with an active curriculum before running a degree audit.');
 const courses=await select(`SELECT cc.course_id,cc.semester_number,cc.course_category,cc.elective_group_id,c.code,c.title,c.credit_hours_theory+c.credit_hours_lab AS credit_hours,eg.name AS elective_group,eg.min_credits AS group_min_credits
  FROM curriculum_courses cc JOIN courses c ON c.id=cc.course_id LEFT JOIN curriculum_elective_groups eg ON eg.id=cc.elective_group_id WHERE cc.curriculum_id=:curriculumId ORDER BY cc.semester_number,cc.sort_order`,{curriculumId:student.curriculumId});
 const completed=await select(`SELECT o.course_id,MAX(r.is_passed) AS is_passed,SUM(r.credit_hours) AS credits FROM student_course_results r JOIN student_enrollments e ON e.id=r.student_enrollment_id JOIN class_sections s ON s.id=e.class_section_id JOIN course_offerings o ON o.id=s.course_offering_id WHERE e.student_id=:studentId GROUP BY o.course_id`,{studentId});
 const passed=new Map(completed.map(row=>[String(row.courseId),Boolean(row.isPassed)]));
 const required=courses.filter(row=>!row.electiveGroupId);const outstanding=required.filter(row=>!passed.get(String(row.courseId))).map(row=>({courseId:row.courseId,code:row.code,title:row.title,reason:'Required course not passed'}));
 const groups=new Map();for(const row of courses.filter(item=>item.electiveGroupId)){const group=groups.get(row.electiveGroupId)??{name:row.electiveGroup,minCredits:Number(row.groupMinCredits??0),earnedCredits:0,courses:[]};if(passed.get(String(row.courseId)))group.earnedCredits+=Number(row.creditHours);group.courses.push({courseId:row.courseId,code:row.code,passed:Boolean(passed.get(String(row.courseId)))});groups.set(row.electiveGroupId,group);}
 for(const group of groups.values())if(group.earnedCredits<group.minCredits)outstanding.push({electiveGroup:group.name,reason:`Elective credits ${group.earnedCredits} of ${group.minCredits} completed`});
 const result={curriculumId:student.curriculumId,requiredCount:required.length,passedRequired:required.length-outstanding.filter(row=>row.courseId).length,electiveGroups:[...groups.values()],outstanding,eligible:outstanding.length===0};
 const id=await insertRow('degree_audits',{studentId,curriculumId:student.curriculumId,result,eligible:result.eligible});await audit({userId:actor.userId,action:'run',entityType:'degree_audit',entityId:id,after:result,context:actor.context});return{id,student,...result};
}
export async function listDegreeAudits(){return select(`SELECT a.id,a.student_id,a.curriculum_id,a.result,a.eligible,a.run_at,s.registration_no,s.full_name FROM degree_audits a JOIN students s ON s.id=a.student_id ORDER BY a.run_at DESC`);}

export async function listConvocations(){return select(`SELECT c.id,c.title,c.held_on,c.venue_room_id,c.status,r.code AS room_code,COUNT(d.student_id) AS conferral_count FROM convocations c JOIN rooms r ON r.id=c.venue_room_id LEFT JOIN degree_conferrals d ON d.convocation_id=c.id GROUP BY c.id,r.code ORDER BY c.held_on DESC`);}
export async function createConvocation(input,actor){const id=await insertRow('convocations',input);await audit({userId:actor.userId,action:'create',entityType:'convocation',entityId:id,after:input,context:actor.context});return selectOne('SELECT * FROM convocations WHERE id=:id',{id});}
export async function eligibleGraduates(){return select(`SELECT s.id,s.registration_no,s.full_name,s.cgpa,a.run_at AS audited_at FROM students s JOIN degree_audits a ON a.id=(SELECT latest.id FROM degree_audits latest WHERE latest.student_id=s.id ORDER BY latest.run_at DESC,latest.id DESC LIMIT 1) AND a.eligible=1 WHERE s.status IN ('active','graduated') AND NOT EXISTS(SELECT 1 FROM degree_conferrals d WHERE d.student_id=s.id) ORDER BY s.registration_no`);}
export async function conferDegree(convocationId,studentId,degreeNo,actor){
 const convocation=await selectOne("SELECT id,status,held_on FROM convocations WHERE id=:id AND status IN ('planned','open')",{id:convocationId});if(!convocation)throw notFound('Active convocation not found');
 const auditResult=await selectOne('SELECT id FROM degree_audits a WHERE student_id=:studentId AND eligible=1 AND id=(SELECT latest.id FROM degree_audits latest WHERE latest.student_id=a.student_id ORDER BY latest.run_at DESC,latest.id DESC LIMIT 1)',{studentId});if(!auditResult)throw fail(409,'VALIDATION_FAILED','The student has no current eligible degree audit.');
 const id=await insertRow('degree_conferrals',{studentId,convocationId,degreeNo,conferredOn:convocation.heldOn});await sequelize.query("UPDATE students SET status='graduated',version=version+1 WHERE id=:studentId",{replacements:{studentId},type:QueryTypes.BULKUPDATE});await audit({userId:actor.userId,action:'confer',entityType:'degree_conferral',entityId:id,after:{studentId,convocationId,degreeNo},context:actor.context});return{id,degreeNo};
}

