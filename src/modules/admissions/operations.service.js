import { QueryTypes } from 'sequelize';
import { sequelize } from '../../db/connection.js';
import { insertRow, select, selectOne } from '../../shared/db/query.js';
import { AppError, notFound } from '../../shared/errors/AppError.js';
import { audit } from '../identity/index.js';

const conflict=(message)=>new AppError(409,'CONFLICT',message);
const invalid=(path,message)=>new AppError(422,'VALIDATION_FAILED','Please correct the highlighted fields',[{path,message}]);

export async function listTestSessions({cycleId}={}) {
  return select(`SELECT s.id,s.cycle_id,s.test_name,s.starts_at,s.duration_min,s.capacity,s.status,s.version,c.code AS cycle_code,c.name AS cycle_name,
    (SELECT COUNT(*) FROM admission_test_candidates tc WHERE tc.session_id=s.id) AS candidate_count
    FROM admission_test_sessions s JOIN admission_cycles c ON c.id=s.cycle_id ${cycleId?'WHERE s.cycle_id=:cycleId':''} ORDER BY s.starts_at DESC`,{cycleId},['capacity','candidateCount']);
}

export async function getTestSession(id) {
  const session=await selectOne(`SELECT s.*,c.code AS cycle_code,c.name AS cycle_name,c.status AS cycle_status FROM admission_test_sessions s JOIN admission_cycles c ON c.id=s.cycle_id WHERE s.id=:id`,{id});
  if(!session)throw notFound('Admission test session not found');
  session.rooms=await select(`SELECT sr.room_id,sr.seat_capacity,r.code AS room_code,r.name AS room_name,r.exam_capacity,b.name AS building_name FROM admission_test_session_rooms sr JOIN rooms r ON r.id=sr.room_id JOIN buildings b ON b.id=r.building_id WHERE sr.session_id=:id ORDER BY b.name,r.code`,{id});
  session.candidates=await select(`SELECT tc.id,tc.application_id,tc.roll_no,tc.seat_room_id,tc.seat_no,tc.attendance,tc.marks,tc.verified_by,tc.status,a.application_no,COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name,r.code AS room_code
    FROM admission_test_candidates tc JOIN admission_applications a ON a.id=tc.application_id LEFT JOIN rooms r ON r.id=tc.seat_room_id WHERE tc.session_id=:id ORDER BY tc.roll_no,a.application_no`,{id});
  return session;
}

/** DATETIME values are stored in UTC (docs/02); always bind them as 'YYYY-MM-DD HH:MM:SS' UTC strings. */
const utc=(value)=>new Date(value).toISOString().slice(0,19).replace('T',' ');

export async function createTestSession(input,actor) {
  const cycle=await selectOne('SELECT id,code FROM admission_cycles WHERE id=:id',{id:input.cycleId});
  if(!cycle)throw invalid('cycleId','Choose an admission cycle.');
  if(!input.rooms.length)throw invalid('rooms','Choose at least one venue room.');
  const rooms=await select('SELECT id,code,exam_capacity FROM rooms WHERE id IN (:ids) AND status=\'active\' AND is_bookable=1',{ids:input.rooms.map((room)=>room.roomId)},['examCapacity']);
  if(rooms.length!==input.rooms.length)throw invalid('rooms','One or more rooms are unavailable.');
  for(const item of input.rooms){const room=rooms.find((candidate)=>candidate.id===item.roomId);if(item.seatCapacity>room.examCapacity)throw invalid('rooms',`${room.code} has an exam capacity of ${room.examCapacity}.`);}
  const end=utc(new Date(input.startsAt).getTime()+input.durationMin*60_000);input={...input,startsAt:utc(input.startsAt)};
  const transaction=await sequelize.transaction();
  try{
    for(const room of rooms){const occupied=await selectOne(`SELECT id FROM room_bookings WHERE room_id=:roomId AND status='confirmed' AND starts_at < :endsAt AND ends_at > :startsAt LIMIT 1`,{roomId:room.id,startsAt:input.startsAt,endsAt:end},[],transaction);if(occupied)throw conflict(`Room ${room.code} is already booked for this time.`);}
    const capacity=input.rooms.reduce((sum,room)=>sum+room.seatCapacity,0);
    const [id]=await sequelize.query('INSERT INTO admission_test_sessions (cycle_id,test_name,starts_at,duration_min,capacity,status) VALUES (:cycleId,:testName,:startsAt,:durationMin,:capacity,\'scheduled\')',{replacements:{...input,capacity},type:QueryTypes.INSERT,transaction});
    for(const room of input.rooms){await sequelize.query('INSERT INTO admission_test_session_rooms (session_id,room_id,seat_capacity) VALUES (:id,:roomId,:seatCapacity)',{replacements:{id,...room},type:QueryTypes.INSERT,transaction});await sequelize.query('INSERT INTO room_bookings (room_id,starts_at,ends_at,booking_type,source_type,source_id,title,booked_by,status) VALUES (:roomId,:startsAt,:endsAt,\'admission_test\',\'admission_test_session\',:id,:title,:userId,\'confirmed\')',{replacements:{roomId:room.roomId,startsAt:input.startsAt,endsAt:end,id,title:input.testName,userId:actor.userId},type:QueryTypes.INSERT,transaction});}
    await transaction.commit();
    await audit({userId:actor.userId,action:'create',entityType:'admission_test_session',entityId:id,after:input,context:actor.context});
    return getTestSession(id);
  }catch(error){await transaction.rollback();throw error;}
}

export async function allocateTestCandidates(sessionId,actor) {
  const session=await getTestSession(sessionId);
  if(!['scheduled','draft'].includes(session.status))throw conflict('Candidates can only be allocated once before roll slips are published.');
  const applicants=await select(`SELECT DISTINCT a.id,a.application_no FROM admission_applications a JOIN admission_application_preferences ap ON ap.application_id=a.id JOIN admission_cycle_programs cp ON cp.id=ap.cycle_program_id
    WHERE a.cycle_id=:cycleId AND a.status='eligible' AND cp.requires_test=1 ORDER BY a.application_no`,{cycleId:session.cycleId});
  const capacity=session.rooms.reduce((sum,room)=>sum+Number(room.seatCapacity),0);
  if(applicants.length>capacity)throw conflict(`${applicants.length} eligible applicants exceed the ${capacity} available seats.`);
  const transaction=await sequelize.transaction();
  try{
    let candidateIndex=0;
    for(const room of session.rooms){
      for(let seat=1;seat<=room.seatCapacity&&candidateIndex<applicants.length;seat++,candidateIndex++){
        const applicant=applicants[candidateIndex];
        const rollNo=`${session.cycleCode}-T${String(session.id).padStart(3,'0')}-${String(candidateIndex+1).padStart(4,'0')}`;
        await sequelize.query(`INSERT INTO admission_test_candidates (session_id,application_id,roll_no,seat_room_id,seat_no,attendance,status)
          VALUES (:sessionId,:applicationId,:rollNo,:roomId,:seat,'unmarked','allocated') ON DUPLICATE KEY UPDATE roll_no=VALUES(roll_no),seat_room_id=VALUES(seat_room_id),seat_no=VALUES(seat_no),status='allocated'`,{replacements:{sessionId,applicationId:applicant.id,rollNo,roomId:room.roomId,seat},type:QueryTypes.INSERT,transaction});
      }
    }
    await sequelize.query("UPDATE admission_test_sessions SET status='allocated',version=version+1 WHERE id=:sessionId",{replacements:{sessionId},type:QueryTypes.BULKUPDATE,transaction});
    await transaction.commit();
  }catch(error){await transaction.rollback();throw error;}
  await audit({userId:actor.userId,action:'allocate',entityType:'admission_test_session',entityId:sessionId,after:{candidateCount:applicants.length},context:actor.context});
  return getTestSession(sessionId);
}

export async function publishTestSession(sessionId,action,actor) {
  const session=await selectOne('SELECT id,status FROM admission_test_sessions WHERE id=:sessionId',{sessionId});
  if(!session)throw notFound('Admission test session not found');
  const next={roll_slips:'roll_slips_published',results:'results_published'}[action];
  if(action==='roll_slips'&&session.status!=='allocated')throw conflict('Allocate candidates before publishing roll slips.');
  if(action==='results'){
    if(session.status!=='marks_verified')throw conflict('Verify the marks grid before publishing results.');
    await sequelize.query("UPDATE admission_test_candidates SET status='results_published' WHERE session_id=:sessionId",{replacements:{sessionId},type:QueryTypes.BULKUPDATE});
  }
  await sequelize.query('UPDATE admission_test_sessions SET status=:next,version=version+1 WHERE id=:sessionId',{replacements:{sessionId,next},type:QueryTypes.BULKUPDATE});
  await audit({userId:actor.userId,action:`publish_${action}`,entityType:'admission_test_session',entityId:sessionId,before:{status:session.status},after:{status:next},context:actor.context});
  return getTestSession(sessionId);
}

export async function saveTestMarks(sessionId,rows,actor,verify=false) {
  const session=await selectOne('SELECT id,status FROM admission_test_sessions WHERE id=:sessionId',{sessionId});
  if(!session)throw notFound('Admission test session not found');
  if(!['allocated','roll_slips_published','marks_entered'].includes(session.status))throw conflict('The session is not ready for marks entry.');
  const transaction=await sequelize.transaction();
  try{
    for(const item of rows){
      const marks=item.marks===null||item.marks===undefined?null:Number(item.marks);
      if(marks!==null&&(marks<0||marks>100))throw invalid('marks','Test marks must be between 0 and 100.');
      await sequelize.query('UPDATE admission_test_candidates SET attendance=:attendance,marks=:marks,status=\'marked\' WHERE id=:id AND session_id=:sessionId',{replacements:{...item,marks,sessionId},type:QueryTypes.BULKUPDATE,transaction});
    }
    const next=verify?'marks_verified':'marks_entered';
    if(verify){
      const missing=await selectOne('SELECT COUNT(*) AS total FROM admission_test_candidates WHERE session_id=:sessionId AND (attendance=\'unmarked\' OR (attendance=\'present\' AND marks IS NULL))',{sessionId},['total']);
      if(missing.total)throw conflict('Mark attendance and marks for every candidate before verifying.');
      await sequelize.query('UPDATE admission_test_candidates SET verified_by=:userId WHERE session_id=:sessionId',{replacements:{sessionId,userId:actor.userId},type:QueryTypes.BULKUPDATE,transaction});
    }
    await sequelize.query('UPDATE admission_test_sessions SET status=:next,version=version+1 WHERE id=:sessionId',{replacements:{sessionId,next},type:QueryTypes.BULKUPDATE,transaction});
    await transaction.commit();
  }catch(error){await transaction.rollback();throw error;}
  await audit({userId:actor.userId,action:verify?'verify_marks':'save_marks',entityType:'admission_test_session',entityId:sessionId,after:{rowCount:rows.length},context:actor.context});
  return getTestSession(sessionId);
}

export async function listInterviews({cycleId}={}) {
  const rows=await select(`SELECT i.id,i.application_id,i.cycle_program_id,i.scheduled_at,i.duration_min,i.room_id,i.online_link,i.panel,i.score,i.remarks,i.status,a.application_no,
    COALESCE(JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.fullName')),JSON_UNQUOTE(JSON_EXTRACT(a.personal,'$.name')),'Applicant') AS applicant_name,p.code AS program_code,p.name AS program_name,r.code AS room_code
    FROM admission_interviews i JOIN admission_applications a ON a.id=i.application_id JOIN admission_cycle_programs cp ON cp.id=i.cycle_program_id JOIN programs p ON p.id=cp.program_id LEFT JOIN rooms r ON r.id=i.room_id ${cycleId?'WHERE a.cycle_id=:cycleId':''} ORDER BY i.scheduled_at`,{cycleId},['score']);
  for(const row of rows)row.panel=typeof row.panel==='string'?JSON.parse(row.panel):row.panel;
  return rows;
}

export async function createInterviews(input,actor) {
  if(!input.applicationIds.length)throw invalid('applicationIds','Choose at least one eligible application.');
  const cp=await selectOne(`SELECT cp.id,cp.cycle_id,cp.program_id,p.code FROM admission_cycle_programs cp JOIN programs p ON p.id=cp.program_id WHERE cp.id=:id AND cp.cycle_id=:cycleId`,{id:input.cycleProgramId,cycleId:input.cycleId});
  if(!cp)throw invalid('cycleProgramId','Choose a programme offered in this cycle.');
  // Panel members are HR employees with a portal account (docs/13 §11.0).
  const panel=await select("SELECT u.id FROM users u JOIN employees e ON e.user_id=u.id WHERE u.id IN (:panel) AND u.status='active' AND e.status IN ('active','on_leave')",{panel:input.panel});
  if(panel.length!==new Set(input.panel).size)throw invalid('panel','Every panel member must be an active employee with a portal account.');
  const transaction=await sequelize.transaction();
  try{
    for(const applicationId of input.applicationIds){
      const eligible=await selectOne(`SELECT id FROM admission_applications WHERE id=:applicationId AND cycle_id=:cycleId AND status='eligible'`,{applicationId,cycleId:input.cycleId});
      if(!eligible)throw invalid('applicationIds','All selected applicants must be eligible in this cycle.');
      const endsAt=utc(new Date(input.scheduledAt).getTime()+input.durationMin*60_000);
      if(input.roomId){
        const clash=await selectOne(`SELECT id FROM room_bookings WHERE room_id=:roomId AND status='confirmed' AND starts_at < :endsAt AND ends_at > :startsAt LIMIT 1`,{roomId:input.roomId,startsAt:utc(input.scheduledAt),endsAt});
        if(clash)throw conflict('The selected room is already booked for that time.');
      }
      const slotStart=new Date(new Date(input.scheduledAt).getTime()+input.durationMin*60_000*input.applicationIds.indexOf(applicationId));
      const slotEnd=new Date(slotStart.getTime()+input.durationMin*60_000);
      if(input.roomId){
        const [clash]=await sequelize.query(`SELECT id FROM room_bookings WHERE room_id=:roomId AND status='confirmed' AND starts_at < :endsAt AND ends_at > :startsAt LIMIT 1`,{replacements:{roomId:input.roomId,startsAt:utc(slotStart),endsAt:utc(slotEnd)},type:QueryTypes.SELECT,transaction});
        if(clash)throw conflict('The selected room is already booked for one of the interview slots.');
      }
      const [interviewId]=await sequelize.query(`INSERT INTO admission_interviews (application_id,cycle_program_id,scheduled_at,duration_min,room_id,online_link,panel,status)
        VALUES (:applicationId,:cycleProgramId,:scheduledAt,:durationMin,:roomId,:onlineLink,:panel,'scheduled')`,{replacements:{applicationId,cycleProgramId:cp.id,scheduledAt:utc(slotStart),durationMin:input.durationMin,roomId:input.roomId??null,onlineLink:input.onlineLink??null,panel:JSON.stringify(input.panel)},type:QueryTypes.INSERT,transaction});
      if(input.roomId)await sequelize.query(`INSERT INTO room_bookings (room_id,starts_at,ends_at,booking_type,source_type,source_id,title,booked_by,status) VALUES (:roomId,:startsAt,:endsAt,'admission_test','admission_interview',:interviewId,:title,:userId,'confirmed')`,{replacements:{roomId:input.roomId,startsAt:utc(slotStart),endsAt:utc(slotEnd),interviewId,title:`Admission interview · ${cp.code}`,userId:actor.userId},type:QueryTypes.INSERT,transaction});
    }
    await transaction.commit();
  }catch(error){await transaction.rollback();throw error;}
  await audit({userId:actor.userId,action:'schedule',entityType:'admission_interview',after:input,context:actor.context});
  return listInterviews({cycleId:input.cycleId});
}

export async function saveInterviewScores(id,criteria,actor) {
  const interview=await selectOne('SELECT id FROM admission_interviews WHERE id=:id',{id});
  if(!interview)throw notFound('Interview not found');
  if(!criteria.length)throw invalid('criteria','Add at least one score criterion.');
  const tx=await sequelize.transaction();
  try{
    for(const criterion of criteria)await sequelize.query(`INSERT INTO admission_interview_scores (interview_id,criterion,score,remarks,scored_by) VALUES (:id,:criterion,:score,:remarks,:userId)
      ON DUPLICATE KEY UPDATE score=VALUES(score),remarks=VALUES(remarks),scored_by=VALUES(scored_by)`,{replacements:{id,...criterion,userId:actor.userId},type:QueryTypes.INSERT,transaction:tx});
    const average=criteria.reduce((sum,item)=>sum+Number(item.score),0)/criteria.length;
    await sequelize.query("UPDATE admission_interviews SET score=:average,status='scored',version=version+1 WHERE id=:id",{replacements:{id,average},type:QueryTypes.BULKUPDATE,transaction:tx});
    await tx.commit();
  }catch(error){await tx.rollback();throw error;}
  await audit({userId:actor.userId,action:'score',entityType:'admission_interview',entityId:id,after:{criteria},context:actor.context});
  return select('SELECT criterion,score,remarks,scored_by FROM admission_interview_scores WHERE interview_id=:id',{id});
}
