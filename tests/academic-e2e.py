import requests, json, sys
B='http://localhost:8123/api'
s=requests.Session()
r=s.post(B+'/admin/login',json={'email':'admin@test.local','password':'Sup3rSecret!Pass123'}); assert r.status_code==200, r.text
fails=[]; passed=0
def call(m,p,body=None,expect=None,label=None):
    global passed
    r=s.request(m,B+p,json=body)
    try: j=r.json()
    except Exception: j={'raw':r.text[:200]}
    if expect is not None:
        if r.status_code!=expect:
            fails.append(f"{label or m+' '+p}: expected {expect} got {r.status_code} {json.dumps(j)[:300]}")
        else: passed+=1
    return r.status_code,j
def check(cond,label):
    global passed
    if cond: passed+=1
    else: fails.append('CHECK FAILED: '+label)
def d(j): return j.get('data')

# ---- reference data
_,j=call('GET','/admin/degree-types',expect=200); types={t['code']:t for t in d(j)}
check({'ADP','BS4','MS','PHD','DIPLOMA','SHORT_COURSE'}<=set(types),'seeded degree types present')
check(types['BS4']['awardLevel']=='BACHELOR','BS4 award level')
_,j=call('GET','/admin/programme-structure-rules',expect=200); rules={x['code']:x for x in d(j)}
check(rules['HEC-UEP-1.1-BS4']['minimumCreditHours']==124 and rules['HEC-UEP-1.1-BS4']['minimumGraduationCgpa']==2,'BS4 rule values')

# ---- structure rule editing rules
st,j=call('PATCH',f"/admin/programme-structure-rules/{rules['HEC-UEP-1.1-BS4']['id']}",{'minimumCreditHours':100},expect=409,label='published rule locked')
st,j=call('POST','/admin/programme-structure-rules',{'degreeTypeId':types['BS4']['id'],'code':'X1','name':'Overlap','effectiveFrom':'2024-01-01','status':'PUBLISHED'},expect=409,label='overlapping published rule rejected')
st,j=call('POST','/admin/programme-structure-rules',{'degreeTypeId':types['BS4']['id'],'code':'X2','name':'Bad','effectiveFrom':'2030-01-01','minimumCreditHours':200,'maximumCreditHours':100},expect=400,label='min>max rejected')
st,j=call('POST','/admin/programme-structure-rules',{'degreeTypeId':types['DIPLOMA']['id'],'code':'DIP-DRAFT','name':'Draft diploma rule','effectiveFrom':'2026-01-01'},expect=201,label='draft rule created')

# ---- structure: unit, dept, degrees, programs
_,j=call('POST','/admin/academic-units',{'name':'Faculty of Computing','code':'FOC','unitType':'FACULTY'},expect=201,label='unit'); unit=d(j)['id']
_,j=call('POST','/admin/departments',{'name':'Dept of Computer Science','code':'DCS','academicUnitId':unit},expect=201,label='dept'); dept=d(j)['id']
_,j=call('POST','/admin/degrees',{'name':'Bachelor of Science (Test)','abbreviation':'BST','typicalDuration':'4','degreeTypeId':types['BS4']['id']},expect=201,label='degree BS'); degBS=d(j)['id']
_,j=call('POST','/admin/degrees',{'name':'Associate Degree (Test)','abbreviation':'ADPT','typicalDuration':'2','degreeTypeId':types['ADP']['id']},expect=201,label='degree ADP'); degADP=d(j)['id']
_,j=call('POST','/admin/degrees',{'name':'Diploma (Test)','abbreviation':'DIPT','typicalDuration':'1','degreeTypeId':types['DIPLOMA']['id']},expect=201,label='degree DIP'); degDIP=d(j)['id']
_,j=call('POST','/admin/degrees',{'name':'Short Course (Test)','abbreviation':'SCT','typicalDuration':'1','degreeTypeId':types['SHORT_COURSE']['id']},expect=201,label='degree SC'); degSC=d(j)['id']
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degBS,'name':'BS Computer Science','code':'BSCS','totalSemesters':8,'creditHours':128,'durationValue':4,'durationUnit':'YEARS','intakeTerms':['FALL','SPRING'],'accreditationBody':'NCEAC','entryRequirement':'HSSC (pre-engineering / ICS)'},expect=201,label='program BSCS'); bscs=d(j)['id']
check(j.get('warnings')==[],'BSCS no warnings: %s'%j.get('warnings'))
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degBS,'name':'BS Thin','code':'BSTHIN','totalSemesters':6,'creditHours':100},expect=201,label='program thin'); check(len(j.get('warnings',[]))>=2,'thin program warned: %s'%j.get('warnings'))
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degBS,'name':'Bad','code':'BADP','minimumSemesters':9,'maximumSemesters':8},expect=400,label='min>max semesters')
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degBS,'name':'Bad2','code':'BADP2','durationValue':3},expect=400,label='duration needs unit')
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degADP,'name':'ADP Computer Science','code':'ADPCS','totalSemesters':4,'creditHours':64,'intakeTerms':['FALL']},expect=201,label='program ADP'); adpcs=d(j)['id']
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degDIP,'name':'Diploma in Web Development','code':'DWD','totalSemesters':2,'isCreditBearing':True,'creditHours':30,'durationValue':1,'durationUnit':'YEARS'},expect=201,label='program diploma'); dwd=d(j)['id']
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degSC,'name':'Smart Python Bootcamp','code':'SPB','isCreditBearing':False,'durationValue':8,'durationUnit':'WEEKS','totalContactHours':64,'creditHours':3},expect=400,label='non-credit with credits rejected')
st,j=call('POST','/admin/programs',{'departmentId':dept,'degreeId':degSC,'name':'Smart Python Bootcamp','code':'SPB','isCreditBearing':False,'durationValue':8,'durationUnit':'WEEKS','totalContactHours':64},expect=201,label='program short course'); spb=d(j)['id']

# ---- course structure
def course(code,name,credits,theory=None,practical=None,ctype=None,**kw):
    b={'code':code,'name':name,'creditHours':credits,'departmentId':dept}
    if theory is not None: b['theoryCreditHours']=theory
    if practical is not None: b['practicalCreditHours']=practical
    if ctype: b['courseType']=ctype
    b.update(kw); return b
st,j=call('POST','/admin/courses',course('T1','Theory w practical',3,2,1,'THEORY'),expect=400,label='theory with practical rejected')
st,j=call('POST','/admin/courses',course('T2','Lab w theory',3,3,0,'LAB'),expect=400,label='lab without practical rejected')
st,j=call('POST','/admin/courses',course('T3','Mismatch',3,1,1),expect=400,label='split mismatch rejected')
st,j=call('POST','/admin/courses',course('T4','Non credit w credits',2,isCreditBearing=False),expect=400,label='non-credit with credits')
st,j=call('POST','/admin/courses',course('T5','Theory+Lab ok',4,3,1,'THEORY_LAB'),expect=201,label='theory_lab ok'); t5=d(j)['id']
st,j=call('POST','/admin/courses',course('T6','Plain default',3),expect=201,label='default split'); check(d(j)['theoryCreditHours']==3 and d(j)['practicalCreditHours']==0,'default 3 -> 3+0'); t6=d(j)['id']
st,j=call('POST','/admin/courses',course('NC1','Orientation',0,isCreditBearing=False,gradingMode='PASS_FAIL'),expect=201,label='non-credit course ok'); nc1=d(j)['id']

# ---- 8-semester compliant BSCS curriculum
cids={}
def mk(code,credits,theory,practical,ctype='THEORY',**kw):
    st,j=call('POST','/admin/courses',course(code,code,credits,theory,practical,ctype,**kw),expect=201,label='course '+code); cids[code]=d(j)['id']; return cids[code]
plan={ # semester -> list of (code,credits,theory,practical,classification)
 1:[('GE101',3,3,0,'GENERAL_EDUCATION'),('GE102',3,3,0,'GENERAL_EDUCATION'),('GE103',3,3,0,'GENERAL_EDUCATION'),('CS101',4,3,1,'DOMAIN_CORE'),('CS102',3,3,0,'DOMAIN_CORE')],
 2:[('GE201',3,3,0,'GENERAL_EDUCATION'),('GE202',3,3,0,'GENERAL_EDUCATION'),('GE203',3,3,0,'GENERAL_EDUCATION'),('CS201',4,3,1,'DOMAIN_CORE'),('CS202',3,3,0,'DOMAIN_CORE')],
 3:[('GE301',3,3,0,'GENERAL_EDUCATION'),('GE302',3,3,0,'GENERAL_EDUCATION'),('CS301',4,3,1,'DOMAIN_CORE'),('CS302',3,3,0,'DOMAIN_CORE'),('MT301',3,3,0,'INTERDISCIPLINARY')],
 4:[('GE401',3,3,0,'GENERAL_EDUCATION'),('GE402',3,3,0,'GENERAL_EDUCATION'),('CS401',4,3,1,'DOMAIN_CORE'),('CS402',3,3,0,'DOMAIN_CORE'),('MT401',3,3,0,'INTERDISCIPLINARY')],
 5:[('CS501',4,3,1,'DOMAIN_CORE'),('CS502',3,3,0,'DOMAIN_CORE'),('CS503',3,3,0,'DOMAIN_CORE'),('CS504',3,3,0,'DOMAIN_CORE'),('CS505',3,3,0,'DOMAIN_CORE')],
 6:[('CS601',4,3,1,'DOMAIN_CORE'),('CS602',3,3,0,'DOMAIN_CORE'),('CS603',3,3,0,'DOMAIN_CORE'),('CS604',3,3,0,'DOMAIN_CORE'),('CS605',3,3,0,'DOMAIN_CORE')],
 7:[('CS701',3,3,0,'DOMAIN_CORE'),('CS702',3,3,0,'DOMAIN_CORE'),('CS703',3,3,0,'DOMAIN_CORE'),('FYP1',3,0,3,'CAPSTONE'),('EL701',4,3,1,'DOMAIN_ELECTIVE'),('EL702',4,3,1,'DOMAIN_ELECTIVE')],
 8:[('CS801',3,3,0,'DOMAIN_CORE'),('CS802',3,3,0,'DOMAIN_CORE'),('CS803',3,3,0,'DOMAIN_CORE'),('INT801',3,0,3,'INTERNSHIP'),('EL801',4,3,1,'DOMAIN_ELECTIVE'),('EL802',4,3,1,'DOMAIN_ELECTIVE')],
}
ctype_of={'CAPSTONE':'CAPSTONE','INTERNSHIP':'INTERNSHIP'}
for sem,items in plan.items():
    for code,cr,th,pr,cl in items:
        ct = ctype_of.get(cl) or ('THEORY_LAB' if pr and th else ('LAB' if pr else 'THEORY'))
        mk(code,cr,th,pr,ct)
_,j=call('POST',f'/admin/programs/{bscs}/curricula',{'code':'BSCS-CUR','name':'BSCS Curriculum'},expect=201,label='curriculum'); cur=d(j)['id']
_,j=call('POST',f'/admin/curricula/{cur}/versions',{'versionNumber':1,'name':'BSCS 2026','effectiveFrom':'2026-08-01'},expect=201,label='version'); ver=d(j)['id']
semid={}
for sem,items in plan.items():
    st,j=call('POST',f'/admin/curriculum-versions/{ver}/semesters',{'semesterNumber':sem,'name':f'Semester {sem}','minimumCredits':12,'maximumCredits':21,'recommendedCredits':16,'typicalSeason':'FALL' if sem%2 else 'SPRING'},expect=201,label=f'cur semester {sem}'); semid[sem]=d(j)['id']
    group=None
    if sem in (7,8):
        st,j=call('POST',f'/admin/curriculum-semesters/{semid[sem]}/elective-groups',{'code':f'EG{sem}','name':f'Domain electives {sem}','minimumCourses':1,'maximumCourses':1,'requiredCredits':4},expect=201,label='group'); group=d(j)['id']
    for i,(code,cr,th,pr,cl) in enumerate(items,1):
        body={'courseId':cids[code],'classification':cl,'isMandatory':cl!='DOMAIN_ELECTIVE','displayOrder':i}
        if cl=='DOMAIN_ELECTIVE': body['electiveGroupId']=group
        call('POST',f'/admin/curriculum-semesters/{semid[sem]}/courses',body,expect=201,label=f'alloc {code}')

# prerequisites to render in outline
call('POST',f"/admin/courses/{cids['CS201']}/prerequisites",{'prerequisiteCourseId':cids['CS101'],'minimumGrade':'D','isMandatory':True},expect=201,label='prereq')

# ---- compliance
st,j=call('GET',f'/admin/curriculum-versions/{ver}/hec-compliance',expect=200)
c=d(j); t=c['totals']
check(c['compliant'] is True,'BSCS compliant: '+json.dumps([x for x in c['checks'] if x['status']!='PASS'])[:500])
check(t['totalCredits']==128 and t['generalEducationCredits']==30 and t['capstoneCredits']==3 and t['internshipCredits']==3,'totals: '+json.dumps(t)[:400])
check(t['generalEducationCreditsWithinWindow']==30,'GE within first 4 semesters')
check(t['regularSemesterCount']==8,'8 regular semesters')
check(all(x['credits']==16 for x in t['semesterCredits']),'every semester 16 credits (elective group counted once): %s'%t['semesterCredits'])
st,j=call('POST',f'/admin/curriculum-versions/{ver}/validate',expect=200); v=d(j)
check(v['valid'] is True and v['hec']['compliant'] is True,'validate includes hec: '+json.dumps(v)[:300])

# a non-compliant, short curriculum with STRICT enforcement
_,j=call('POST',f'/admin/programs/{bscs}/curricula',{'code':'BSCS-THIN','name':'Thin curriculum'},expect=201,label='thin curriculum'); cur2=d(j)['id']
_,j=call('POST',f'/admin/curricula/{cur2}/versions',{'versionNumber':1,'name':'Thin','effectiveFrom':'2026-08-01'},expect=201,label='thin version'); ver2=d(j)['id']
_,j=call('POST',f'/admin/curriculum-versions/{ver2}/semesters',{'semesterNumber':1,'name':'S1','minimumCredits':3,'maximumCredits':30,'typicalSeason':'FALL'},expect=201,label='thin sem'); sem2=d(j)['id']
call('POST',f'/admin/curriculum-semesters/{sem2}/courses',{'courseId':t6,'classification':'CORE','isMandatory':True,'displayOrder':1},expect=201,label='thin alloc')
st,j=call('POST',f'/admin/curriculum-versions/{ver2}/submit',expect=200,label='advisory allows submit of thin version')
# new draft version to test STRICT
_,j=call('POST',f'/admin/curricula/{cur2}/versions',{'versionNumber':2,'name':'Thin 2','effectiveFrom':'2026-08-01'},expect=201); ver3=d(j)['id']
_,j=call('POST',f'/admin/curriculum-versions/{ver3}/semesters',{'semesterNumber':1,'name':'S1','minimumCredits':3,'maximumCredits':30},expect=201); sem3=d(j)['id']
call('POST',f'/admin/curriculum-semesters/{sem3}/courses',{'courseId':t6,'classification':'CORE','isMandatory':True,'displayOrder':1},expect=201)
call('PATCH',f"/admin/programme-structure-rules/{rules['HEC-UEP-1.1-BS4']['id']}",{'enforcementMode':'STRICT'},expect=200,label='switch rule to STRICT')
st,j=call('POST',f'/admin/curriculum-versions/{ver3}/submit',expect=400,label='STRICT blocks non-compliant submit'); check('HEC_' in json.dumps(j),'strict failure mentions HEC: '+json.dumps(j)[:300])
call('PATCH',f"/admin/programme-structure-rules/{rules['HEC-UEP-1.1-BS4']['id']}",{'enforcementMode':'ADVISORY'},expect=200,label='switch rule back')

# ---- publish good version
for step in ('submit','approve','publish'):
    st,j=call('POST',f'/admin/curriculum-versions/{ver}/{step}',expect=200,label='version '+step)

# ---- outline
st,j=call('GET',f'/admin/programs/{bscs}/course-outline',expect=200); o=d(j)
check(len(o['selectedVersion']['semesters'])==8,'outline 8 semesters')
cs101=[c for c in o['selectedVersion']['semesters'][0]['courses'] if c['code']=='CS101'][0]
check(cs101['creditNotation']=='4 (3+1)','credit notation: '+cs101['creditNotation'])
cs201=[c for c in o['selectedVersion']['semesters'][1]['courses'] if c['code']=='CS201'][0]
check(cs201['prerequisites'][0]['code']=='CS101','prereq in outline')
check(o['structureRule']['code']=='HEC-UEP-1.1-BS4','rule resolved in outline')
st,j=call('GET',f'/public/programs/{bscs}/course-outline',expect=200); po=d(j)
check('compliance' not in po and 'cohorts' not in po and po['selectedVersion']['status']=='PUBLISHED','public outline sanitised')
check(po['totals']['totalCredits']==128,'public totals')
st,j=call('GET',f'/public/programs/{adpcs}/course-outline',expect=200); check(d(j)['selectedVersion'] is None,'public outline empty without published curriculum')

# ---- calendar: academic year, terms
_,j=call('POST','/admin/academic-years',{'code':'2026-27X','name':'AY 2026-27 (test)','startDate':'2026-08-01','endDate':'2027-07-31'},expect=201,label='academic year'); ay=d(j)['id']
mkS=lambda code,name,seq,tt,season,sd,ed,ts,te: call('POST',f'/admin/academic-years/{ay}/semesters',{'code':code,'name':name,'sequenceNumber':seq,'termType':tt,'season':season,'startDate':sd,'endDate':ed,'teachingStart':ts,'teachingEnd':te},expect=201,label='semester '+code)
st,j=mkS('F26','Fall 2026',1,'REGULAR','FALL','2026-08-15','2026-12-31','2026-08-31','2026-12-20'); fall=d(j)['id']; check(j.get('warnings')==[],'fall 16+ weeks no warnings: %s'%j.get('warnings'))
st,j=mkS('SP27','Spring 2027',2,'REGULAR','SPRING','2027-01-10','2027-05-31','2027-02-01','2027-03-01'); spring=d(j)['id']; check(len(j.get('warnings',[]))==1,'short spring warned')
st,j=mkS('SU27','Summer 2027',3,'SUMMER',None,'2027-06-10','2027-07-30','2027-06-15','2027-07-25'); summer=d(j)['id']; check(d(j)['season']=='SUMMER','summer season auto-set'); check(len(j.get('warnings',[]))==1,'short summer warned: %s'%j.get('warnings'))
call('POST',f'/admin/academic-years/{ay}/semesters',{'code':'F26B','name':'Dup fall','sequenceNumber':4,'termType':'REGULAR','season':'FALL','startDate':'2026-08-20','endDate':'2026-08-25'},expect=409,label='duplicate season rejected')
call('POST',f'/admin/academic-years/{ay}/semesters',{'code':'BADSUM','name':'Bad','sequenceNumber':5,'termType':'REGULAR','season':'SUMMER','startDate':'2027-07-01','endDate':'2027-07-10'},expect=400,label='regular summer season rejected')

# ---- admission session links
st,j=call('POST','/admin/admission-sessions',{'name':'Fall 2026 Intake','academicYear':'2026-27X','academicYearId':ay,'intakeSemesterId':fall,'sessionType':'FALL','applicationStartDate':'2026-05-01','applicationEndDate':'2026-07-15','status':'OPEN','isActive':True},label='session')
if st!=201: fails.append('session create: %s %s'%(st,json.dumps(j)[:300]))
else:
    passed+=1; sess=d(j)['id']
    check(d(j)['academicYearId']==ay,'session linked to year')
    call('POST','/admin/admission-sessions',{'name':'Bad','academicYear':'2026-27X','intakeSemesterId':spring,'sessionType':'FALL','applicationStartDate':'2026-05-01','applicationEndDate':'2026-07-15','status':'DRAFT','isActive':True},expect=400,label='FALL session cannot feed SPRING semester')
    st,j=call('POST',f'/admin/admission-sessions/{sess}/programs/{bscs}',{'availableSeats':100,'applicationFee':2000,'curriculumVersionId':ver},label='session program')
    if st not in (200,201): fails.append('session program: %s %s'%(st,json.dumps(j)[:300]))
    else: passed+=1
    call('POST',f'/admin/admission-sessions/{sess}/programs/{adpcs}',{'availableSeats':50,'applicationFee':1000,'curriculumVersionId':ver},expect=400,label='offering with another programme version rejected')
    call('POST',f'/admin/admission-sessions/{sess}/programs/{dwd}',{'availableSeats':50,'applicationFee':1000,'curriculumVersionId':ver3},expect=400,label='offering with draft version rejected')

# ---- pathways, cohorts
st,j=call('POST','/admin/programme-pathways',{'fromProgramId':adpcs,'toProgramId':bscs,'pathwayType':'ARTICULATION','entrySemesterNumber':5,'minimumCgpa':2.0,'maximumTransferCreditHours':64},expect=201,label='ADP->BS articulation'); pw=d(j)['id']
call('POST','/admin/programme-pathways',{'fromProgramId':adpcs,'toProgramId':bscs,'pathwayType':'ARTICULATION','entrySemesterNumber':5},expect=409,label='duplicate pathway')
call('POST','/admin/programme-pathways',{'fromProgramId':adpcs,'toProgramId':bscs,'pathwayType':'ARTICULATION','entrySemesterNumber':12},expect=400,label='entry beyond target semesters')
call('POST','/admin/programme-pathways',{'fromProgramId':bscs,'toProgramId':adpcs,'pathwayType':'EXIT_AWARD'},expect=400,label='exit award needs semester')
call('POST','/admin/programme-pathways',{'fromProgramId':bscs,'toProgramId':adpcs,'pathwayType':'EXIT_AWARD','exitAfterSemesterNumber':4,'minimumCreditHoursCompleted':60},expect=201,label='BS exit award ADP')
call('POST','/admin/programme-pathways',{'fromQualification':'BA/BSc (2-year, annual)','toProgramId':bscs,'pathwayType':'LATERAL_ENTRY','entrySemesterNumber':5},expect=201,label='lateral entry from external')
call('POST','/admin/programme-pathways',{'toProgramId':bscs,'pathwayType':'ARTICULATION','entrySemesterNumber':5},expect=400,label='articulation needs source')
st,j=call('GET',f'/admin/programme-pathways?programId={bscs}',expect=200); check(len(d(j))==3,'3 pathways for BSCS')

call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver,'code':'BSCS-F26','name':'BSCS Fall 2026','entrySemesterId':fall,'admissionSessionId':sess,'intakeCapacity':100,'status':'ACTIVE'},expect=201,label='cohort fall 2026')
call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver,'code':'BSCS-F26','name':'dup','entrySemesterId':fall},expect=409,label='duplicate cohort code')
call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver,'code':'BSCS-SU','name':'summer intake','entrySemesterId':summer},expect=400,label='summer intake not accepted by programme')
call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver,'code':'BSCS-X5','name':'x','entrySemesterId':fall,'entrySemesterNumber':6},expect=400,label='entry at 6 without pathway')
call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver2,'code':'BSCS-BAD','name':'x','entrySemesterId':fall},expect=400,label='cohort with other/unpublished version rejected or not approved')
call('POST','/admin/programme-cohorts',{'programId':adpcs,'curriculumVersionId':ver,'code':'ADP-BAD','name':'x','entrySemesterId':fall},expect=400,label='version of another programme rejected')
call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver,'code':'BSCS-NOENTRY','name':'x'},expect=400,label='cohort needs entry semester or dates')
call('POST','/admin/programme-cohorts',{'programId':bscs,'curriculumVersionId':ver,'code':'BSCS-F26-L5','name':'BSCS Fall 2026 ADP transfers','entrySemesterId':fall,'entrySemesterNumber':5},expect=201,label='lateral cohort at semester 5 with pathway')

# ---- offerings
st,j=call('GET',f'/admin/semesters/{fall}/offering-suggestions',expect=200); sug=d(j); codes={x['code'] for x in sug}
check({'GE101','CS101','CS102'}<=codes and 'CS501' in codes,'fall suggestions include sem1 and sem5 courses: %s'%sorted(codes))
check('CS201' not in codes,'fall excludes sem2 courses')
st,j=call('POST',f'/admin/semesters/{fall}/generate-offerings',expect=200); check(len(d(j)['created'])==len(sug),'generated one offering per demanded course')
st,j=call('POST',f'/admin/semesters/{fall}/generate-offerings',expect=200); check(len(d(j)['created'])==0,'generate is idempotent')
st,j=call('GET',f'/admin/semesters/{spring}/offering-suggestions',expect=200); codes2={x['code'] for x in d(j)}; check('CS201' in codes2 and 'CS601' in codes2 and 'CS101' not in codes2,'spring = sem2 + sem6: %s'%sorted(codes2))
st,j=call('GET',f'/admin/semesters/{summer}/offering-suggestions',expect=200); check(d(j)==[] and j.get('note'),'summer has no curriculum demand')
call('POST','/admin/course-offerings',{'courseId':cids['CS101'],'semesterId':summer},expect=400,label='regular summer offering needs reason')
st,j=call('POST','/admin/course-offerings',{'courseId':cids['CS101'],'semesterId':summer,'offeringPurpose':'REPEAT','maximumSections':2},expect=201,label='summer repeat offering'); so=d(j)['id']
call('POST','/admin/course-offerings',{'courseId':cids['CS101'],'semesterId':summer,'offeringPurpose':'REPEAT'},expect=409,label='dup offering')
call('POST','/admin/course-offerings',{'courseId':cids['CS102'],'semesterId':summer,'offeringPurpose':'REGULAR','summerExceptionReason':'Approved by Academic Council AC-335'},expect=201,label='summer regular with exception')
call('POST','/admin/course-offerings',{'courseId':cids['CS301'],'semesterId':fall,'summerExceptionReason':'x'},expect=400,label='exception reason only for summer')
call('PATCH',f'/admin/course-offerings/{so}',{'status':'OPEN'},expect=409,label='cannot open without sections')
call('POST',f'/admin/course-offerings/{so}/sections',{'sectionCode':'A','capacity':40},expect=201,label='section A')
call('POST',f'/admin/course-offerings/{so}/sections',{'sectionCode':'A','capacity':40},expect=409,label='dup section')
call('POST',f'/admin/course-offerings/{so}/sections',{'sectionCode':'B','capacity':40},expect=201,label='section B')
call('POST',f'/admin/course-offerings/{so}/sections',{'sectionCode':'C','capacity':40},expect=409,label='max sections enforced')
call('PATCH',f'/admin/course-offerings/{so}',{'status':'OPEN'},expect=200,label='open offering')
call('DELETE',f'/admin/course-offerings/{so}',expect=409,label='cannot delete open offering')
st,j=call('GET',f'/admin/course-offerings?semesterId={summer}',expect=200); check(len(d(j))==2,'2 summer offerings listed')
st,j=call('GET','/admin/course-offerings?termType=SUMMER',expect=200); check(len(d(j))==2,'termType filter')

# ---- requirements
st,j=call('POST',f'/admin/programs/{bscs}/requirements',{'code':'TOTAL','name':'Total credit hours','category':'TOTAL_CREDIT_HOURS','requirementType':'MINIMUM_CREDITS','requiredValue':124,'unit':'credit_hours','curriculumVersionId':ver},expect=201,label='requirement total'); rq=d(j)['id']
call('POST',f'/admin/programs/{bscs}/requirements',{'code':'TOTAL','name':'dup','category':'TOTAL_CREDIT_HOURS','requirementType':'MINIMUM_CREDITS','requiredValue':124,'curriculumVersionId':ver},expect=409,label='dup requirement code')
call('POST',f'/admin/programs/{bscs}/requirements',{'code':'FYP','name':'Capstone','category':'MANDATORY_COURSES','requirementType':'ALL','curriculumVersionId':ver,'courseIds':[cids['FYP1'],cids['INT801']]},expect=201,label='mandatory courses requirement')
call('POST',f'/admin/programs/{bscs}/requirements',{'code':'CGPA','name':'Minimum CGPA','category':'MINIMUM_CGPA','requirementType':'MINIMUM_VALUE','requiredValue':2.0,'unit':'cgpa','curriculumVersionId':ver},expect=201,label='cgpa requirement')
st,j=call('POST',f'/admin/programs/{bscs}/requirements/validate?curriculumVersionId={ver}',expect=200); v=d(j); print('REQ VALIDATE', json.dumps({k:v[k] for k in v if k!='summary'})[:600])
st,j=call('GET',f'/admin/programs/{bscs}/requirements?curriculumVersionId={ver}',expect=200); check(len(d(j))==3,'3 requirements listed')
call('PATCH',f'/admin/programme-requirements/{rq}',{'requiredValue':128},expect=200,label='edit draft requirement')

# ---- diploma and short course
_,j=call('POST',f'/admin/programs/{dwd}/curricula',{'code':'DWD-CUR','name':'Diploma curriculum'},expect=201); dcur=d(j)['id']
_,j=call('POST',f'/admin/curricula/{dcur}/versions',{'versionNumber':1,'name':'DWD 2026','effectiveFrom':'2026-08-01'},expect=201); dver=d(j)['id']
_,j=call('POST',f'/admin/curriculum-versions/{dver}/semesters',{'semesterNumber':1,'name':'Term 1','minimumCredits':0,'maximumCredits':20,'typicalSeason':'ANY'},expect=201); dsem=d(j)['id']
call('POST',f'/admin/curriculum-semesters/{dsem}/courses',{'courseId':t5,'classification':'CORE','isMandatory':True,'displayOrder':1},expect=201)
call('POST',f'/admin/curriculum-semesters/{dsem}/courses',{'courseId':nc1,'classification':'NON_CREDIT','isMandatory':True,'displayOrder':2},expect=201)
st,j=call('GET',f'/admin/curriculum-versions/{dver}/hec-compliance',expect=200); c=d(j); check(c['ruleCode'] is None and c['compliant'] and c['totals']['totalCredits']==4,'diploma: institution-defined, non-credit excluded: '+json.dumps(c['totals'])[:200])
for step in ('submit','approve','publish'): call('POST',f'/admin/curriculum-versions/{dver}/{step}',expect=200,label='diploma '+step)
call('POST','/admin/programme-cohorts',{'programId':dwd,'curriculumVersionId':dver,'code':'DWD-JAN27','name':'Diploma Jan 2027','startDate':'2027-01-10','endDate':'2027-12-20'},expect=201,label='diploma cohort by dates')
call('POST','/admin/programme-cohorts',{'programId':dwd,'curriculumVersionId':dver,'code':'DWD-BADD','name':'x','startDate':'2027-12-20','endDate':'2027-01-10'},expect=400,label='end before start')
# short course
st,j=call('POST','/admin/courses',course('SPB1','Python Basics Module',0,isCreditBearing=False,courseType='WORKSHOP',gradingMode='NON_GRADED',contactHoursPerWeek=8),expect=201,label='short course module'); spb1=d(j)['id']
_,j=call('POST',f'/admin/programs/{spb}/curricula',{'code':'SPB-CUR','name':'Bootcamp'},expect=201); scur=d(j)['id']
_,j=call('POST',f'/admin/curricula/{scur}/versions',{'versionNumber':1,'name':'SPB v1','effectiveFrom':'2026-08-01'},expect=201); sver=d(j)['id']
_,j=call('POST',f'/admin/curriculum-versions/{sver}/semesters',{'semesterNumber':1,'name':'Block 1','minimumCredits':0,'maximumCredits':1},expect=201); ssem=d(j)['id']
call('POST',f'/admin/curriculum-semesters/{ssem}/courses',{'courseId':spb1,'classification':'NON_CREDIT','isMandatory':True,'displayOrder':1},expect=201)
for step in ('submit','approve','publish'): call('POST',f'/admin/curriculum-versions/{sver}/{step}',expect=200,label='short course '+step)
call('POST','/admin/programme-cohorts',{'programId':spb,'curriculumVersionId':sver,'code':'SPB-B1','name':'Bootcamp batch 1','startDate':'2027-02-01','endDate':'2027-03-28','status':'ACTIVE'},expect=201,label='short course batch')
st,j=call('GET',f'/public/programs/{spb}/course-outline',expect=200); check(d(j)['selectedVersion']['semesters'][0]['courses'][0]['creditNotation']=='0 (non-credit)','non-credit notation')

# ---- overview
st,j=call('GET','/admin/academic-structure/overview',expect=200); ov=d(j); print('COUNTS',ov['counts']); print('ATTENTION',[(a['code'],a['count']) for a in ov['attention']])
check(ov['counts']['programmes']==6 or ov['counts']['programmes']>=5,'overview counts programmes')
st,j=call('GET','/admin/course-offerings?semesterId=999',expect=200)

print('PASSED',passed,'FAILED',len(fails))
for f in fails: print(' -',f)
